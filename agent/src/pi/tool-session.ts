import type { ToolCall } from "@earendil-works/pi-ai";
import type { Catalog, Lineage } from "../agent/tools/datasets.js";
import type { ToolOutcome } from "../agent/tools/index.js";
import { preview } from "../agent/tools/results.js";
import type { LoopOptions } from "./loop.js";
import type { Thread } from "./threads.js";
import { execute } from "./tools.js";

type Planned = { number: number; seq: number; args: ToolCall["arguments"] };
type Dependencies = Pick<LoopOptions, "off" | "core" | "store" | "thread" | "env" | "signal">;

/** All parallel calls read the same snapshot. Reserve names in issue order, never completion order. */
export class ToolSession {
  private readonly datasets: Catalog;
  private nextId: number;
  private planned = new Map<string, Planned>();
  private visible = new Map<string, Catalog[string]>();
  private reservations = new Map<string, string>();

  constructor(private deps: Dependencies, saved: Thread | null) {
    this.datasets = { ...saved?.datasets };
    this.nextId = saved?.nextId ?? 1;
  }

  plan(requests: ToolCall[], completed: number) {
    this.planned.clear();
    this.reservations.clear();
    for (const [key, ref] of Object.entries(this.datasets)) {
      if (ref.expires <= Date.now()) delete this.datasets[key];
    }
    this.visible = new Map(Object.entries(this.datasets));
    for (const [i, request] of requests.entries()) {
      this.planned.set(request.id, { number: this.nextId++, seq: completed + 1 + i, args: request.arguments });
      const name = request.arguments?.dataset;
      if (typeof name === "string" && !this.reservations.has(name)) this.reservations.set(name, request.id);
    }
  }

  call(id: string) {
    const call = this.planned.get(id);
    if (!call) throw Error("Tool call missing from current model reply");
    return call;
  }

  async execute(id: string, name: string, args: Record<string, unknown>): Promise<ToolOutcome & {lineage?: Lineage}> {
    const start = Date.now();
    const { core, store, thread, env, signal } = this.deps;
    const inputs = new Set<string>();
    const read = async (table: string) => {
      const ref = this.visible.get(table);
      if (!ref) throw Error("Unknown or expired dataset: " + table + ". Available: " + ([...this.visible.keys()].join(", ") || "none"));
      inputs.add(table);
      return store.get(thread, ref);
    };
    try {
      if (!core.tools.some(t => t.function.name === name)) throw Error("Unavailable tool");
      const table = typeof args.dataset === "string" ? args.dataset : undefined;
      if (table && (this.visible.has(table) || this.reservations.get(table) !== id))
        throw Error("Dataset name already used. Choose another name.");
      const value = await execute(name, args, {catalog: core.catalog, read, signal, env, off: this.deps.off});
      const lineage: Lineage = { id: table ?? "step-" + this.call(id).number, inputs: [...inputs] };
      if (table && Array.isArray(value)) {
        signal.throwIfAborted();
        const ref = await store.put(thread, value);
        this.datasets[table] = ref;
        lineage.rows = value.length;
        lineage.fields = Object.keys(value[0] ?? {}).slice(0, 30);
        lineage.expires = ref.expires;
      }
      return {ok:true, args, ms:Date.now()-start, text:preview(lineage.id, value), lineage};
    } catch (err) {
      const reason = err instanceof Error ? err.message.slice(0, 600) : "Tool failed";
      return {ok:false, args, ms:Date.now()-start, text:"Error: " + reason};
    }
  }

  snapshot() {
    return { datasets: this.datasets, nextId: this.nextId };
  }
}
