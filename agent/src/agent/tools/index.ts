import { localTool, type Core } from "./core.js";
import type { CrmEnv } from "../../sandbox/crm/environment.js";
import { preview, resolve, type Results } from "./results.js";

export interface ToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
}
export interface ToolRequest {
  id: string;
  name: string;
  arguments: string;
}
export interface ToolOutcome {
  ok: boolean;
  args: Record<string, unknown>;
  ms: number;
  /** Text returned to the model. */
  text: string;
  value?: unknown;
}

/** Arguments for display. Invalid JSON is reported when the call runs. */
export function parseArgs(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text || "{}");
  } catch {
    return {};
  }
}

export async function runTool(r: ToolRequest, id: string, results: Results, env: CrmEnv, core?: Core): Promise<ToolOutcome> {
  const start = Date.now();
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(r.arguments || "{}");
    const local = core && localTool(core, r.name, args, results);
    if (local !== undefined) return { ok: true, args, ms: Date.now() - start, text: preview(id, local), value: local };
    const full = resolve(args, results);
    if (typeof full.query === "string") args = { ...args, query: full.query };
    const { value, error } = await env.tool(r.name, full);
    if (error) throw Error(error);
    return { ok: true, args, ms: Date.now() - start, text: preview(id, value), value };
  } catch (e) {
    const message = e instanceof SyntaxError ? "Arguments are not valid JSON" : e instanceof Error ? e.message : String(e);
    return { ok: false, args, ms: Date.now() - start, text: `Error: ${message}` };
  }
}
