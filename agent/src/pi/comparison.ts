import type { ToolCall } from "../sandbox/types.js";

/** A cheap warning for ID selection across several grouped CRM results.
 * No business-specific ranking logic or access to reference answers. */
export function comparisonReminder(answer: string, calls: ToolCall[], sql = true): string | undefined {
  if (!/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(answer)) return;
  const grouped = new Map<string, string[]>();
  const combined: string[][] = [];
  for (const {ok, tool, args, lineage} of calls) {
    if (!ok || !lineage) continue;
    if (tool === "analyze_datasets" && lineage.inputs.length > 1) combined.push(lineage.inputs);
    if (tool !== "query_crm_soql" || !lineage.rows || !/\bGROUP\s+BY\b/i.test(String(args.query))) continue;
    for (const field of lineage.fields ?? []) {
      if (!/id$/i.test(field)) continue;
      const key = field.toLowerCase();
      grouped.set(key, [...(grouped.get(key) ?? []), lineage.id]);
    }
  }
  for (const [key, tables] of grouped) {
    if (tables.length < 2 || combined.some(inputs => tables.every(table => inputs.includes(table)))) continue;
    return "Verify the ID before submitting. Grouped datasets " + tables.join(", ") + " share " + key +
      ". " + (sql ? "Use analyze_datasets to compare" : "Compare") + " the relevant aggregates by key, keeping tied candidates and applying the requested priorities in order. Do not match by row position.";
  }
}
