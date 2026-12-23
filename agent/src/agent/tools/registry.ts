/** Public contracts shared by pi and the comparison runner. */
import { z } from "zod";
import type { ToolDefinition } from "./index.js";
import { skillName, skillDescription } from "./skills.js";

export const field = z.string().trim().min(1).max(100);
const source = z
  .string()
  .regex(/^r[1-9]\d*$/)
  .describe(
    "Optional. Omit for the current dataset. Specify a result ID to select an earlier dataset or disambiguate parallel queries.",
  );
export const metric = z.strictObject({
  name: field,
  op: z.enum(["count", "count_if", "distinct", "sum", "avg", "min", "max"]),
  field: field.optional(),
  equals: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
});
export const calculation = z.strictObject({
  source,
  group_by: z.array(field).max(5).optional(),
  metrics: z.array(metric).min(1).max(12).optional(),
  derive: z
    .array(
      z.strictObject({
        name: field,
        op: z.enum(["divide", "multiply", "subtract", "add", "days_between"]),
        left: field,
        right: z.union([field, z.number()]),
      }),
    )
    .max(8)
    .optional(),
  sort: z.strictObject({ field, direction: z.enum(["asc", "desc"]) }).optional(),
  limit: z.number().int().positive().max(10000).optional(),
});
export const schemas = {
  list_objects: z.strictObject({}),
  describe_object: z.strictObject({ object: field }),
  load_skill: z.strictObject({ name: skillName }),
  inspect_result: z.strictObject({ source }),
  read_result: z.strictObject({
    source,
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    fields: z.array(field).min(1).max(30).optional(),
  }),
  compute: calculation,
  chart: z.strictObject({
    source,
    kind: z.enum(["bar", "line"]),
    title: field,
    label: field,
    value: field,
    unit: z.string().max(30),
  }),
};
type Local = keyof typeof schemas;
const help: Record<Local, string> = {
  list_objects: "List CRM objects and field counts in the active org.",
  describe_object: "Get field types, filterability, descriptions and references for an object.",
  load_skill: skillDescription,
  inspect_result: "Inspect a prior row list by id (e.g. r1): size, fields and missing counts.",
  read_result:
    "Page a prior list by result id. Zero-based offset, optional field projection, default 10 rows. Check preview size before advancing.",
  compute:
    "Process all rows of a result id. Optional group_by requires metrics. count counts rows, count_if requires field and equals (strict), other metrics require field and skip nulls. Then derive from output columns in order (left minus right for days_between, division by zero gives null), then sort and limit. Without metrics derive per input row.",
  chart:
    "Draw a requested bar comparison or line trend from 1-30 aggregate rows, in source order. Use unique labels and a numeric value column. Supply a display unit or empty string. No personal data.",
};
const remote = new Set([
  "issue_soql_query",
  "issue_sosl_query",
  "get_start_date",
  "get_period",
  "search_knowledge_articles",
  "search_products",
]);
function parameters(name: Local) {
  const schema = z.toJSONSchema(schemas[name]);
  if (schema.required) schema.required = schema.required.filter((key) => key !== "source");
  return schema;
}
export function coreDefinitions(tools: ToolDefinition[], free: boolean): ToolDefinition[] {
  const local = (Object.keys(schemas) as Local[]).filter((k) => free || k !== "chart");
  return [
    ...tools.filter((t) => remote.has(t.function.name)),
    ...local.map((name) => ({
      type: "function" as const,
      function: { name, description: help[name], parameters: parameters(name) },
    })),
  ];
}
