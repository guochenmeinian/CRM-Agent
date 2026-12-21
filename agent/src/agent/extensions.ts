/**
 * Opt-in extensions on top of the official ReAct baseline (off by default, `--extensions` to enable):
 *   - local tools in <tool>{json}</tool>: load_skill, read_result (paging), compute (group / aggregate)
 *   - query results are stored as r1, r2… and the model sees a 20-row page instead of the full rows
 *   - guard pre-checks simple SOQL projections against the schema before calling Salesforce
 * With extensions off the agent sees exactly the upstream prompt and full query outputs.
 */
import { z } from "zod";
import type { EnvOpened } from "../sandbox/crm/environment.js";
import type { Row } from "../sandbox/types.js";

const SKILLS = {
  "metric-analysis":
    "Clarify time range, unit, eligibility and denominator separately. Inspect history for ownership changes. Deduplicate by entity before aggregating. Exclusions for duration may differ from eligibility. Check ties and nulls.",
  "lead-qualification":
    "Retrieve the latest call transcripts linked to the lead and applicable knowledge articles. Find evidence for Budget, Authority, Need and Timeline independently. Separate missing evidence from contradictions and return only the requested factors.",
  "policy-compliance":
    "Identify the product or quote and its line items. Retrieve applicable policy articles. Compare each actual price, quantity and configuration to the applicable rule. Never invent thresholds. Cite the violated article IDs when requested.",
};

const PAGE_ROWS = 20;
const PAGE_CHARS = 8000;
const CELL_CHARS = 4000;

const field = z.string().min(1).max(100);
export const localTool = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("load_skill"), name: z.enum(Object.keys(SKILLS) as (keyof typeof SKILLS)[]) }),
  z.object({
    tool: z.literal("read_result"),
    id: field,
    column: field.optional(),
    charOffset: z.number().int().nonnegative().default(0),
    offset: z.number().int().nonnegative().default(0),
  }),
  z.object({
    tool: z.literal("compute"),
    id: field,
    group: field.optional(),
    field: field.optional(),
    op: z.enum(["count", "distinct", "sum", "avg", "min", "max"]),
    where: z.record(field, z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  }),
]);
export type LocalTool = z.infer<typeof localTool>;

/** Appended to the official system prompt when extensions are on. */
export const EXTENSIONS_PROMPT = `
# Local tools
Besides <execute> and <respond> you may use one local tool per turn: <tool>{json}</tool>.
Query results are stored as r1, r2, … and you see the first ${PAGE_ROWS} rows with the total count.
- {"tool":"read_result","id":"r1","offset":20} reads the next page. For a truncated text cell add "column" and "charOffset" (${CELL_CHARS} chars per chunk), with offset = row index.
- {"tool":"compute","id":"r1","op":"sum","field":"Amount","group":"OwnerId","where":{"IsWon":true}} aggregates rows locally and stores the result as a new id. Operations: count, distinct, sum, avg, min, max; field is required except for count; where is exact match.
- {"tool":"load_skill","name":"..."} returns a checklist. Skills: ${Object.keys(SKILLS).join(", ")}.`;

/** Simple SOQL projection check: unknown object or field → message for the model; "" when it looks fine. */
export function queryError(query: string, schema: EnvOpened["schema"]): string {
  if (/^FIND\s*\{/i.test(query)) return "";
  const match = /^SELECT\s+([\s\S]+?)\s+FROM\s+(\w+)\b/i.exec(query);
  if (!match) return "Expected SELECT ... FROM or FIND {...}";
  if (match[1].includes("(") && /\bSELECT\b/i.test(match[1])) return ""; // nested projection: let Salesforce decide
  const obj = schema.find((o) => o.object.toLowerCase() === match[2].toLowerCase());
  if (!obj) return `Unknown object: ${match[2]}.`;
  const names = Object.keys(obj.fields);
  // Salesforce compound names may be omitted from a component-only schema.
  if (names.includes("FirstName") && names.includes("LastName")) names.push("Name");
  for (const col of match[1].split(",").map((c) => c.trim())) {
    if (!/^\w+$/.test(col) || names.some((n) => n.toLowerCase() === col.toLowerCase())) continue;
    return `Unknown field ${col} on ${obj.object}. Available: ${names.join(", ")}`;
  }
  return "";
}

/**
 * Query results of one thread. Backed by a plain object so it lives in the LangGraph state (and checkpoints);
 * `added` holds what this step stored, which is what the node returns.
 */
export class Workspace {
  readonly added: Record<string, Row[]> = {};
  constructor(private readonly results: Record<string, Row[]> = {}) {}

  private get size() {
    return Object.keys(this.results).length + Object.keys(this.added).length;
  }

  private rows(id: string): Row[] {
    const rows = this.added[id] ?? this.results[id];
    if (!rows) throw Error("Unknown result " + id);
    return rows;
  }

  save(rows: Row[]): string {
    const id = "r" + (this.size + 1);
    this.added[id] = rows;
    return this.page(id, 0);
  }

  private page(id: string, offset: number): string {
    const rows = this.rows(id);
    const page = rows.slice(offset, offset + PAGE_ROWS).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [
          k,
          typeof v === "string" && v.length > CELL_CHARS ? v.slice(0, CELL_CHARS) + "… [truncated]" : v,
        ]),
      ),
    );
    while (page.length > 1 && JSON.stringify(page).length > PAGE_CHARS) page.pop();
    const end = offset + page.length;
    return JSON.stringify({ id, total: rows.length, offset, next: end < rows.length ? end : null, rows: page });
  }

  run(a: LocalTool): string {
    if (a.tool === "load_skill") return SKILLS[a.name];
    const rows = this.rows(a.id);
    if (a.tool === "read_result") {
      if (!a.column) return this.page(a.id, a.offset);
      const value = rows[a.offset]?.[a.column];
      if (typeof value !== "string") throw Error("Expected a text column and valid row offset");
      const end = a.charOffset + CELL_CHARS;
      return JSON.stringify({ text: value.slice(a.charOffset, end), nextCharOffset: end < value.length ? end : null });
    }
    return this.save(compute(rows, a));
  }
}

function compute(rows: Row[], a: Extract<LocalTool, { tool: "compute" }>): Row[] {
  if (!a.field && a.op !== "count") throw Error("Missing field");
  const get = (row: Row, key: string) => {
    if (!Object.hasOwn(row, key)) throw Error("Missing column " + key);
    return row[key];
  };
  const groups = new Map<unknown, unknown[]>();
  if (!a.group) groups.set(null, []);
  for (const row of rows) {
    if (Object.entries(a.where ?? {}).some(([key, value]) => get(row, key) !== value)) continue;
    const key = a.group ? get(row, a.group) : null;
    const values = groups.get(key) ?? [];
    const value = a.field ? get(row, a.field) : 1;
    if (value != null) values.push(value);
    groups.set(key, values);
  }
  return Array.from(groups, ([group, values]) => {
    if (a.op === "count") return { group, value: values.length };
    if (a.op === "distinct") return { group, value: new Set(values).size };
    const nums = values.map((v) => {
      if (typeof v !== "number" || !Number.isFinite(v)) throw Error("Expected numeric column");
      return v;
    });
    if (!nums.length) return { group, value: null };
    const sum = nums.reduce((x, y) => x + y, 0);
    const value =
      a.op === "avg"
        ? sum / nums.length
        : a.op === "min"
          ? nums.reduce((x, y) => Math.min(x, y))
          : a.op === "max"
            ? nums.reduce((x, y) => Math.max(x, y))
            : sum;
    return { group, value };
  });
}
