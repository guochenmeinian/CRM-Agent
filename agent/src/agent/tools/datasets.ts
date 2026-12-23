import { parseArgs, runTool, type ToolOutcome, type ToolRequest } from "./index.js";
import type { Core } from "./core.js";
import type { ResultStore, Stored } from "./store.js";
import type { Results } from "./results.js";
import type { CrmEnv } from "../../sandbox/crm/environment.js";

export type Lineage = { id: string; inputs: string[]; rows?: number; fields?: string[]; expires?: number };
export type Catalog = Record<string, Stored>;
type Context = { store: ResultStore; thread: string; env: CrmEnv };
const readers = new Set(["compute", "read_result", "inspect_result", "chart"]);
export const producers = new Set([
  "compute",
  "issue_soql_query",
  "issue_sosl_query",
  "search_knowledge_articles",
  "search_products",
]);

export async function executeStep(
  ctx: Context,
  core: Core,
  requests: ToolRequest[],
  base: number,
  refs: Catalog,
  current: string | null,
) {
  const added: Catalog = {};
  const active = Object.fromEntries(Object.entries(refs).filter(([, v]) => v.expires > Date.now()));
  const outputs = await Promise.all(
    requests.map(async (request, i): Promise<ToolOutcome & { lineage?: Lineage }> => {
      const id = "r" + (base + i);
      const args = parseArgs(request.arguments);
      const start = Date.now();
      try {
        if (readers.has(request.name) && args?.source === undefined) {
          if (!current)
            throw Error("No unambiguous dataset. Specify source from an earlier successful query or computation.");
          args.source = current;
          request = { ...request, arguments: JSON.stringify(args) };
        }
        const inputs = new Set<string>();
        for (const [key, v] of Object.entries(args ?? {})) {
          if (typeof v !== "string") continue;
          if (key === "query") {
            for (const m of v.matchAll(/:(r\d+)/g)) inputs.add(m[1]);
          } else if (key === "source" || !readers.has(request.name)) {
            const m = /^(r\d+)(?:\.[\w.]+)?$/.exec(v);
            if (m) inputs.add(m[1]);
          }
        }
        const data: Results = {};
        for (const input of inputs) {
          if (!refs[input]) throw Error("There is no result " + input + ". Repeat the query or use a previous step.");
          data[input] = await ctx.store.get(ctx.thread, refs[input]);
        }
        const out = await runTool(request, id, data, ctx.env, core);
        if (!out.ok) return out;
        const lineage: Lineage = { id, inputs: [...inputs] };
        if (Array.isArray(out.value)) {
          lineage.rows = out.value.length;
          lineage.fields = Object.keys(out.value[0] ?? {}).slice(0, 30);
          const stored = await ctx.store.put(ctx.thread, out.value);
          added[id] = stored;
          lineage.expires = stored.expires;
        }
        return { ...out, lineage, ms: Date.now() - start };
      } catch (e) {
        const reason =
          e instanceof Error && /^(Result |There is no result|No unambiguous)/.test(e.message)
            ? e.message
            : "Cannot access dataset. Retry the query.";
        return { ok: false, args, ms: Date.now() - start, text: "Error: " + reason };
      }
    }),
  );
  const sources = requests.flatMap((r, i) => (producers.has(r.name) ? [outputs[i].lineage] : []));
  const next = !sources.length ? current : sources.length === 1 && sources[0]?.expires ? sources[0].id : null;
  return { outputs, refs: { ...active, ...added }, next };
}
