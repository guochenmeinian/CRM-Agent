/** Only the referenced datasets are materialized for a call. */
export type Results = Record<string, unknown>;

const PREVIEW_CHARS = 16000;
const REF = /^(r\d+)(?:\.([\w.]+))?$/;
const MAX_BOUND = 500;

/** Field names ignore case, as in SOQL. */
const field = (record: unknown, path: string) =>
  path.split(".").reduce<any>((v, k) => Object.entries(v ?? {}).find(([name]) => name.toLowerCase() === k.toLowerCase())?.[1], record);

/** The value of r1, or one field of its records without gaps and duplicates for r1.OwnerId. */
export function lookup(ref: string, results: Results): unknown {
  const [, id, path] = /^([a-z][a-z0-9_]*)(?:\.([\w.]+))?$/.exec(ref)!;
  if (!Object.hasOwn(results, id)) throw Error(`There is no result ${id}. Available: ${Object.keys(results).join(", ") || "none"}. Results of the same turn cannot be used yet`);
  const value = results[id];
  if (!path) return value;
  if (!Array.isArray(value)) throw Error(`${id} is not a list of records`);
  const values = [...new Set(value.map((r) => field(r, path)).filter((v) => v != null))];
  if (!values.length) throw Error(`${id} has no values for ${path}. Fields: ${Object.keys(value[0] ?? {}).join(", ") || "none, it is empty"}`);
  return values;
}

/** Replace result ids in tool arguments. Inside SOQL and SOSL, `:r1.Id` becomes a list of quoted values. */
export function resolve(args: Record<string, unknown>, results: Results): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).map(([key, v]) => {
      if (typeof v !== "string") return [key, v];
      if (key === "query") return [key, bind(v, results)];
      return [key, REF.test(v) ? lookup(v, results) : v];
    }),
  );
}

function bind(query: string, results: Results): string {
  const bare = query.replace(/'(?:\\.|[^'\\])*'/g, "''");
  const relative = /\b(?:LAST|NEXT|THIS)_\w+(?::\d+)?|\b(?:TODAY|YESTERDAY|TOMORROW)\b/i.exec(bare);
  if (relative && /^\s*select/i.test(query)) throw Error(`${relative[0]} depends on the server clock. Use explicit dates`);
  return query.replace(/'(?:\\.|[^'\\])*'|\(\s*:(r\d+|[a-z][a-z0-9_]*(?:\.\w+)+)\s*\)|:([a-z][a-z0-9_]*(?:\.\w+)+|r\d+\b)/g, (match, inner?: string, plain?: string) => {
    const ref = inner ?? plain;
    if (!ref) return match;
    const found = lookup(ref, results);
    const values = Array.isArray(found) ? found : Object.keys(found as object);
    if (!values.length) throw Error(`${ref} is empty`);
    if (values.some((v) => typeof v === "object")) throw Error(`${ref} is a list of records. Name one field, e.g. ${ref}.Id`);
    if (values.length > MAX_BOUND) throw Error(`${ref} has ${values.length} values. Use a subquery instead: Id IN (SELECT … FROM …)`);
    return `(${values.map((v) => (typeof v === "string" ? `'${v.replace(/[\\']/g, "\\$&")}'` : v)).join(", ")})`;
  });
}

/** What the model reads. Lists are cut after whole items, long text only when a single item is over the limit. */
export function preview(id: string, value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify({ result: id, value });
  if (!Array.isArray(value)) {
    const entries = Object.entries(value);
    if (!entries.length) return JSON.stringify({ result: id, value, note: EMPTY });
    const ranked = entries.length > 1 && entries.every(([, v]) => typeof v === "number");
    if (ranked) entries.sort((a, b) => (b[1] as number) - (a[1] as number));
    const shown = take(entries);
    return JSON.stringify({ result: id, value: Object.fromEntries(shown), ...(ranked && { order: "highest first" }), ...cut(id, shown.length, entries.length) });
  }
  if (!value.length) return JSON.stringify({ result: id, total: 0, items: [], note: EMPTY });
  const items = take(value);
  const titles = value.slice(items.length).map((v) => v?.Title).filter(Boolean).slice(0, 15);
  return JSON.stringify({ result: id, total: value.length, items, ...(titles.length && { more_titles: titles }), ...cut(id, items.length, value.length) });
}

const EMPTY = "Nothing matched. Check the dates, Ids and names used.";
const cut = (id: string, shown: number, total: number) =>
  shown < total && { note: `Showing ${shown} of ${total}. ${id} holds all of them for later calls. To read totals, group in SOQL.` };

function take<T>(items: T[]): T[] {
  const out: T[] = [];
  let chars = 0;
  for (const item of items) {
    const text = JSON.stringify(item);
    if (out.length && chars + text.length > PREVIEW_CHARS) break;
    chars += text.length;
    out.push(text.length > PREVIEW_CHARS ? shorten(item) : item);
  }
  return out;
}

function shorten<T>(item: T): T {
  if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
  return Object.fromEntries(
    Object.entries(item).map(([k, v]) => [k, typeof v === "string" && v.length > PREVIEW_CHARS ? `${v.slice(0, PREVIEW_CHARS)}…[${v.length} chars]` : v]),
  ) as T;
}
