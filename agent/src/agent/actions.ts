/** What the model decided to do in one step. */
import type { EnvAction } from "../sandbox/crm/environment.js";
import type { ToolRequest } from "./tools/index.js";

export type Action = EnvAction | { name: "tools"; content: ToolRequest[] };

const tag = (name: string, text: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1].trim();

/** Baseline: upstream ChatAgent.message_action_parser. The first <execute> wins, then <respond>. */
export function parseAction(text: string): EnvAction | null {
  const query = tag("execute", text);
  if (query) return { name: "execute", content: query };
  const answer = tag("respond", text);
  return answer ? { name: "respond", content: answer } : null;
}

/** With tools: a message without tool calls is the answer. The <check> part stays out of it. */
export function parseAnswer(text: string): EnvAction | null {
  const answer = tag("answer", text) ?? text.replace(/<check>[\s\S]*?(<\/check>|$)/, "").replace(/<\/?answer>/g, "").trim();
  return answer ? { name: "respond", content: answer } : null;
}

export const queryKind = (query: string) => (/^FIND\b/i.test(query) ? "SOSL" : "SOQL");

/** Name shown in traces. */
export function toolName(a: Action): string {
  if (a.name === "tools") return [...new Set(a.content.map((c) => c.name))].join(" + ");
  return a.name === "execute" ? queryKind(a.content) : "respond";
}
