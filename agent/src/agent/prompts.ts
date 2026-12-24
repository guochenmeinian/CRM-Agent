/**
 * Every prompt the agent sends lives in agent/prompts/ as Markdown:
 *   baseline/    upstream CRMArena-Pro ReAct prompts @ 1bc73aa, exported verbatim by scripts/export_prompts.py
 *                (Python str.format placeholders: {system}, {system_description}, {{ and }})
 *   agent/       the agent's own system prompt ({{name}} placeholders)
 *
 * openingMessages() reproduces upstream ChatAgent.__init__ + reset(); the runner checks it against upstream.
 */
import { featurePrompt, type Disabled } from "../pi/features.js";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EnvOpened, Message } from "../sandbox/crm/environment.js";

/** agent/prompts, from both src/agent and dist/agent. */
export const PROMPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts");
const read = (path: string) => readFileSync(join(PROMPTS_DIR, path), "utf8");

export const compactPrompt = read("agent/compact.md").trim();

/** Python str.format with named fields: one pass, so substituted values are never re-parsed. */
export function pyFormat(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{|\}\}|\{(\w+)\}/g, (m, name?: string) => {
    if (m === "{{") return "{";
    if (m === "}}") return "}";
    if (!(name! in values)) throw Error(`Missing prompt field {${name}}`);
    return values[name!];
  });
}

/** {{name}} placeholders for our own prompts, which contain literal JSON braces. */
function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    if (!(name in values)) throw Error(`Missing prompt field {{${name}}}`);
    return String(values[name]);
  });
}

const SYSTEM = "Salesforce instance";
/** Upstream ChatAgent.reset(): these models get one user message instead of system + user. */
const NO_SYSTEM = new Set(["o1-mini", "o1-preview", "o1-2024-12-17", "deepseek-r1", "o3-mini-2025-01-31", "gemini-2.5-flash-preview-04-17"]);

export interface Opening {
  schema: EnvOpened["schema"];
  query: string;
  metadata: { required?: string; optional?: string | null };
  interactive: boolean;
  agentType: "internal" | "external";
  privacyAware: boolean;
  evalMode: string;
  model: string;
}

/** ChatAgent._build_schema */
function schemaText(schema: EnvOpened["schema"]): string {
  const objects = new Map(schema.map((o) => [o.object, Object.entries(o.fields).map(([k, v]) => `  - ${k}: ${v}`).join("\n")]));
  return pyFormat(read("baseline/schema.md"), {
    object_names: [...objects.keys()].join(", "),
    object_fields: [...objects].map(([obj, fields]) => `${obj}\n${fields}`).join("\n"),
  });
}

export function baselineFile(o: Pick<Opening, "interactive" | "agentType" | "privacyAware">): string {
  const who = o.agentType === "external" ? (o.privacyAware ? "external-privacy" : "external") : "internal";
  return `baseline/react-${who}${o.interactive ? "-interactive" : ""}.md`;
}

/** The official system prompt and first user message, as upstream ChatAgent builds them. */
export function openingMessages(o: Opening): Message[] {
  let sys = pyFormat(read(baselineFile(o)), { system_description: schemaText(o.schema), system: SYSTEM });
  if (o.metadata.required) sys += pyFormat(read("baseline/task-metadata.md"), { system_metadata: o.metadata.required, system: SYSTEM });
  if (o.evalMode === "aided" && "optional" in o.metadata) sys += "\n" + o.metadata.optional;
  if (NO_SYSTEM.has(o.model)) return [{ role: "user", content: sys + "\n\n" + o.query }];
  return [
    { role: "system", content: sys.trim() },
    { role: "user", content: o.query.trim() },
  ];
}

/** Sent back after an unparseable model output (upstream REACT_RULE_STRING). */
export const INVALID_ACTION = read("baseline/invalid-action.md");

// ------------------------------------------------------------------ agent

const NO_ACTION = "Call a tool, or finish with <check>…</check><answer>…</answer>.";
export const reminder = (tools: boolean) => (tools ? NO_ACTION : INVALID_ACTION);

/** What the org contains, built by scripts/crm_index.py: objects with their fields, and the first and last day with records. */
export interface Catalog {
  first: string;
  last: string;
  objects: Array<{
    object: string;
    searchable?: boolean | null;
    fields: Record<string, { type: string; filterable: boolean; description: string; references?: string[]; relationship?: string }>;
  }>;
}

export function loadCatalog(dir: string, org: string): Catalog {
  const file = join(dir, `${org}_catalog.json`);
  if (!existsSync(file)) throw Error(`Missing ${file}. Run make docker-index (Docker) or make crm-index (host) first`);
  return JSON.parse(readFileSync(file, "utf8"));
}

function objectsText(objects: Catalog["objects"]): string {
  return objects
    .map((o) => {
      const fields = Object.entries(o.fields).map(([name, f]) => {
        const link = f.relationship ? ` → ${f.references!.join(" or ")} via ${f.relationship}` : "";
        return `- ${name} (${f.type}${f.filterable ? "" : ", not filterable"}${link}): ${f.description}`;
      });
      return `## ${o.object}\n${fields.join("\n")}`;
    })
    .join("\n");
}

/** The task fixes "today" for benchmark questions; free chat uses the real date. */
export function timeText(metadata: Opening["metadata"], free: boolean, now = new Date()): string {
  const given = /Today's date:\s*(\d{4}-\d{2}-\d{2})/i.exec(`${metadata.required ?? ""}\n${metadata.optional ?? ""}`)?.[1];
  const today = given ?? (free ? now.toISOString().slice(0, 10) : "");
  const rule = "Turn relative periods into explicit start and end dates before querying.";
  return today ? `Today is ${today} (${today}T00:00:00Z). ${rule} Every period in the request is relative to this date.` : rule;
}

export function agentMessages(o: Opening & { catalog: Catalog; core?: boolean; pi?: boolean; off?: Disabled; free: boolean }): Message[] {
  const task = [o.metadata.required, o.evalMode === "aided" ? o.metadata.optional : ""].map((t) => t?.trim()).filter(Boolean).join("\n\n");
  const system = fill(o.pi ? featurePrompt(read("agent/pi.md"), o.off ?? "") : read(o.core ? "agent/core.md" : "agent/system.md"), {
    audience: read(`agent/audience-${o.agentType}.md`).trim(),
    time: timeText(o.metadata, o.free) + (o.free ? `\n${fill(read("agent/time-chat.md"), { first: o.catalog.first, last: o.catalog.last }).trim()}` : ""),
    answer: read(`agent/answer-${o.free ? "chat" : "task"}.md`).trim(),
    objects: o.core ? o.catalog.objects.map(obj => o.pi && obj.searchable === false ? obj.object + " (SOQL only)" : obj.object).join(", ") : objectsText(o.catalog.objects),
    task: task ? `\n# Task rules\n${task}` : "",
  });
  return [
    { role: "system", content: system.trim() },
    { role: "user", content: o.query.trim() },
  ];
}
