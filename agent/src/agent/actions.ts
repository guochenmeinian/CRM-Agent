/**
 * Parsing model output into one action, as upstream ChatAgent.message_action_parser does:
 * the first <execute> wins, then <respond>; anything else is an invalid action.
 * With extensions on, <tool>{json}</tool> is also accepted (checked between the two).
 */
import type { EnvAction } from "../sandbox/crm/environment.js";
import { localTool, type LocalTool } from "./extensions.js";

export type Action = EnvAction | { name: "local"; content: LocalTool };

const tag = (name: string, text: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1].trim();

export function parseAction(text: string, extensions = false): Action | null {
  const query = tag("execute", text);
  if (query) return { name: "execute", content: query };
  const body = tag("tool", text);
  if (extensions && body) {
    try {
      return { name: "local", content: localTool.parse(JSON.parse(body)) };
    } catch {
      return null;
    }
  }
  const answer = tag("respond", text);
  return answer ? { name: "respond", content: answer } : null;
}

/** Name shown in traces and tool-call records: SOQL / SOSL for Salesforce queries, else the local tool. */
export function toolName(a: Action): string {
  if (a.name === "local") return a.content.tool;
  if (a.name === "execute") return /^FIND\b/i.test(a.content) ? "SOSL" : "SOQL";
  return "respond";
}
