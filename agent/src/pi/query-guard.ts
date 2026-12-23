import type { Catalog } from "../agent/prompts.js";

/** Conservative preflight. Unknown metadata and nested scopes remain Salesforce's responsibility. */
export function checkQuery(catalog: Catalog, name: string, query: string) {
  const objects = new Map(catalog.objects.map(o => [o.object.toLowerCase(), o]));
  const bare = query.replace(/'(?:\\.|[^'\\])*'/g, "''");
  if (name === "issue_sosl_query") {
    if (!/^\s*FIND\s*\{/i.test(query))
      throw Error("Expected complete SOSL: FIND {keywords} IN ALL FIELDS RETURNING ObjectName(Id). Retry with a searchable object and its fields.");
    const returning = bare.slice(bare.lastIndexOf("}") + 1).split(/\bRETURNING\b/i)[1];
    if (!returning) return;
    for (const match of returning.matchAll(/(?:^|,)\s*(\w+)\s*(?=\(|,|$)/g)) {
      const object = objects.get(match[1].toLowerCase());
      if (object?.searchable === false)
        throw Error(object.object + " does not support SOSL. Use query_crm_soql on a filterable field.");
    }
    return;
  }
  if (/\sJOIN\s+\w/i.test(bare))
    throw Error("SOQL does not support JOIN. Use a relationship path, an IN (SELECT ...) filter or analyze_datasets on separate query results.");
  // Ignore SELECT lists including relationship subqueries. Avoid guessing aliases or paths.
  if (/\(\s*SELECT\b/i.test(bare)) return;
  const order = bare.split(/\bORDER\s+BY\b/i)[1];
  if (order) {
    for (const aggregate of bare.matchAll(/\b((?:COUNT(?:_DISTINCT)?|SUM|MAX|MIN|AVG)\s*\([\w.\s]*\))\s+(\w+)\s*(?=,|FROM\b)/gi)) {
      const alias = aggregate[2];
      if (new RegExp("(?:^|,)\\s*" + alias + "\\b", "i").test(order))
        throw Error("SOQL cannot sort by aggregate alias " + alias + ". Use ORDER BY " + aggregate[1] + " instead.");
    }
  }
  const parts = /\bFROM\s+(\w+)\s+WHERE\s+(.+)/is.exec(bare);
  if (!parts) return;
  const object = objects.get(parts[1].toLowerCase());
  if (!object) return;
  const fields = new Map(Object.entries(object.fields).map(([k, v]) => [k.toLowerCase(), v]));
  for (const m of parts[2].matchAll(/(?:^|\bAND\b|\bOR\b|\bNOT\b|\()\s*(\w+)\s*(?=[=<>!]|(?:LIKE|IN|NOT\s+IN|INCLUDES|EXCLUDES)\b)/gi)) {
    const field = m[1].toLowerCase();
    if (!fields.has(field) && fields.has(field + "__c"))
      throw Error("Check the field name with describe_object. The catalog lists " + m[1] + "__c, not " + m[1] + ".");
    if (fields.get(field)?.filterable === false)
      throw Error(object.object + "." + m[1] + " is not filterable. Select it for inspection but filter by a supported field or resolved ID.");
  }
}
