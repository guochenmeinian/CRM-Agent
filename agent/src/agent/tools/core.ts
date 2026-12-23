/** Interpret validated local calls. Only approved remote calls reach the CRM bridge. */
import type { Catalog } from "../prompts.js";
import type { ToolDefinition } from "./index.js";
import { lookup, type Results } from "./results.js";
import { compute, get, numeric } from "./compute.js";
import { schemas, calculation, field } from "./registry.js";
import { readSkill } from "./skills.js";
export { coreDefinitions } from "./registry.js";

export type Core = { catalog: Catalog; tools: ToolDefinition[] };
type Row = Record<string, unknown>;
function rowsOf(id: string, results: Results): Row[] {
  const data = lookup(id, results);
  if (!Array.isArray(data) || data.some((r) => !r || typeof r !== "object" || Array.isArray(r)))
    throw Error("Expected a list of records");
  return data;
}
// undefined delegates an allowed Salesforce call to the environment.
export function localTool(core: Core, name: string, args: unknown, results: Results): unknown {
  if (!core.tools.some((t) => t.function.name === name)) throw Error("Tool unavailable: " + name);
  switch (name) {
    case "load_skill": {
      const { name } = schemas.load_skill.parse(args);
      return readSkill(name);
    }
    case "list_objects":
      schemas.list_objects.parse(args);
      return core.catalog.objects.map((o) => ({ object: o.object, fields: Object.keys(o.fields).length }));
    case "describe_object": {
      const { object } = schemas.describe_object.parse(args);
      return describeObject(core.catalog, object).fields;
    }
    case "inspect_result": {
      const rows = rowsOf(schemas.inspect_result.parse(args).source, results);
      const counts = new Map<string, number>();
      for (const row of rows)
        for (const [k, v] of Object.entries(row)) counts.set(k, (counts.get(k) ?? 0) + Number(v != null));
      return { total: rows.length, missing: Object.fromEntries([...counts].map(([k, n]) => [k, rows.length - n])) };
    }
    case "read_result": {
      const { source, offset = 0, limit = 10, fields } = schemas.read_result.parse(args);
      return rowsOf(source, results)
        .slice(offset, offset + limit)
        .map((row) => (fields ? Object.fromEntries(fields.map((k) => [k, get(row, k)])) : row));
    }
    case "compute": {
      const a = calculation.parse(args);
      return compute(a, rowsOf(a.source, results));
    }
    case "chart": {
      const a = schemas.chart.parse(args);
      const rows = rowsOf(a.source, results);
      return renderChart(a, rows);
    }
    default:
      return undefined;
  }
}

export function describeObject(catalog: Catalog, object: string) {
  const obj = catalog.objects.find((o) => o.object.toLowerCase() === object.toLowerCase());
  if (!obj) throw Error("Unknown object. Check the object directory.");
  return {
    object: obj.object,
    capabilities: { searchable: obj.searchable ?? null },
    fields: Object.entries(obj.fields).map(([name, meta]) => ({ name, ...meta })),
  };
}

export function renderChart(a: ReturnType<typeof schemas.chart.parse>, data: unknown) {
  if (!Array.isArray(data)) throw Error("Expected a list of records");
  const rows: Row[] = data;
  if (!rows.length || rows.length > 30) throw Error("Chart needs 1-30 rows. Group or filter first.");
  const points = rows.map((r) => {
    const label = get(r, a.label);
    if (typeof label !== "number" && typeof label !== "string") throw Error("Invalid chart label");
    return { label: field.parse(String(label)), value: numeric(get(r, a.value)) };
  });
  if (new Set(points.map((p) => p.label)).size !== points.length) throw Error("Group by label before charting");
  return { ...a, points };
}
