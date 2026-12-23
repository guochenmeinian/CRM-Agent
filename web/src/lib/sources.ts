/* Which data an answer was built from: tool results and the results each of them read. */
import type { IconName } from "@/components/ui/Icon";
import type { LiveCall } from "@/components/chat/Steps";
import type { Lineage } from "./api";

export type Source = { id: string; call: LiveCall; info: Lineage; label: string; title: string; icon: IconName };

const KIND: Record<string, [label: string, icon: IconName]> = {
  query_crm_soql: ["SOQL", "database"],
  issue_soql_query: ["Query", "database"],
  search_crm_sosl: ["SOSL", "search"],
  issue_sosl_query: ["Search", "search"],
  search_products: ["Products", "search"],
  search_knowledge_articles: ["Knowledge", "book"],
  analyze_datasets: ["DuckDB", "bolt"],
  execute_sql: ["SQL analysis", "bolt"],
  compute: ["Calculate", "bolt"],
  chart: ["Chart", "chart"],
  read_result: ["Read rows", "table"],
  inspect_result: ["Check fields", "table"],
};

function titleOf({ tool, args }: LiveCall): string {
  const query = typeof args.query === "string" ? args.query : "";
  if (tool === "query_crm_soql" || tool === "issue_soql_query") return /\bFROM\s+(\w+)/i.exec(query)?.[1] ?? "Salesforce";
  if (tool === "search_crm_sosl" || tool === "issue_sosl_query") return /\bRETURNING\s+(\w+)/i.exec(query)?.[1] ?? "Salesforce";
  if (tool === "analyze_datasets" || tool === "execute_sql") return String(args.dataset ?? "SQL analysis");
  if (tool === "chart") return String(args.title ?? "Chart");
  if (tool === "compute") {
    const named = [args.metrics, args.derive].flatMap((x) => (Array.isArray(x) ? x.map((m) => String(m.name)) : []));
    return named.join(", ") || "Sort and filter";
  }
  return query || String(args.source ?? tool.replaceAll("_", " "));
}

/**
 * Sources of the last turn, with everything they depend on. Follow-ups can read results of earlier turns.
 * A later turn may reuse the ids of a stopped one, so the newest result with an id wins.
 */
export function sourcesOf(turns: LiveCall[][]): Source[] {
  const all = new Map<string, LiveCall>();
  for (const calls of turns) for (const c of calls) if (c.lineage) all.set(c.lineage.id, c);
  const used = new Map<string, Source>();
  const add = (id: string) => {
    const call = all.get(id);
    if (!call || used.has(id)) return;
    const [label, icon] = KIND[call.tool] ?? [call.tool.replaceAll("_", " "), "tool"];
    used.set(id, { id, call, info: call.lineage!, label, icon, title: titleOf(call) });
    call.lineage!.inputs.forEach(add);
  };
  for (const c of turns.at(-1) ?? []) if (c.lineage && KIND[c.tool]) add(c.lineage.id);
  return [...all.keys()].flatMap(id => used.has(id) ? [used.get(id)!] : []);
}

/** A source and everything upstream of it. */
export function upstream(sources: Source[], id: string): Set<string> {
  const byId = new Map(sources.map((x) => [x.id, x]));
  const out = new Set<string>();
  const walk = (k: string) => {
    if (out.has(k) || !byId.has(k)) return;
    out.add(k);
    byId.get(k)!.info.inputs.forEach(walk);
  };
  walk(id);
  return out;
}

export type Table = { columns: string[]; rows: string[][]; total: number };

const text = (v: unknown) => (v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Related records come nested: { Account: { Name } } is shown as the column Account.Name. */
function flat(row: unknown): Record<string, unknown> {
  if (row === null || typeof row !== "object") return { value: row };
  return Object.fromEntries(
    Object.entries(row).filter(([k]) => k !== "attributes").flatMap(([k, v]) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.entries(v).filter(([n]) => n !== "attributes").map(([n, x]) => [`${k}.${n}`, x])
        : [[k, v]]),
  );
}

/** The saved result as a table, or null when it was cut in the middle and cannot be read. */
export function tableOf(result: string): Table | null {
  try {
    const data = JSON.parse(result);
    const value = data.items ?? data.value?.points ?? data.value;
    const list = Array.isArray(value) ? value : value && typeof value === "object"
      ? Object.entries(value).map(([name, v]) => ({ name, value: v })) : [value];
    const rows = list.map(flat);
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return { columns, rows: rows.map((r) => columns.map((c) => text(r[c]))), total: data.total ?? rows.length };
  } catch {
    return null;
  }
}
