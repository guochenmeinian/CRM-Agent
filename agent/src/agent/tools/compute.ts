/** Pure row operations. The executor resolves dataset references before calling these. */
import type { z } from "zod";
import type { calculation, metric } from "./registry.js";
type Row = Record<string, unknown>;

export function get(row: Row, key: string): unknown {
  if (Object.hasOwn(row, key)) return row[key];
  if (key.includes(".")) {
    const [first, ...rest] = key.split(".");
    const parent = get(row, first);
    if (parent == null) return null;
    if (typeof parent === "object") return get(parent as Row, rest.join("."));
  }
  throw Error("Missing column " + key + ". Inspect the source or select it in SOQL.");
}
export function numeric(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw Error("Expected a finite number");
  return v;
}
function timestamp(v: unknown) {
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\d(T|$)/.test(v)) throw Error("Expected ISO date");
  return numeric(Date.parse(v));
}
function aggregate(rows: Row[], m: z.infer<typeof metric>) {
  if (m.op === "count") {
    if (m.field || m.equals !== undefined) throw Error("count takes no field or equals");
    return rows.length;
  }
  if (!m.field) throw Error(m.op + " requires field");
  const all = rows.map((r) => get(r, m.field!));
  if (m.op === "count_if") {
    if (m.equals === undefined) throw Error("count_if requires equals");
    return all.filter((v) => v === m.equals).length;
  }
  if (m.equals !== undefined) throw Error("equals only applies to count_if");
  const present = all.filter((v) => v != null);
  if (m.op === "distinct") return new Set(present).size;
  if (!present.length) return null;
  const ns = present.map(numeric);
  if (m.op === "max") return ns.reduce((a, b) => Math.max(a, b));
  if (m.op === "min") return ns.reduce((a, b) => Math.min(a, b));
  return numeric(ns.reduce((a, b) => a + b, 0) / (m.op === "avg" ? ns.length : 1));
}
export function compute(a: z.infer<typeof calculation>, input: Row[]) {
  const keys = a.group_by ?? [];
  if (keys.length && !a.metrics) throw Error("Grouping requires metrics");
  const names = [...keys, ...(a.metrics ?? []).map((m) => m.name), ...(a.derive ?? []).map((d) => d.name)];
  if (new Set(names).size !== names.length) throw Error("Duplicate output name");
  let rows = input.slice();
  if (a.metrics) {
    const groups = new Map<string, Row[]>();
    if (!keys.length) groups.set("[]", []);
    for (const r of input) {
      const id = JSON.stringify(keys.map((k) => get(r, k)));
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id)!.push(r);
    }
    rows = Array.from(groups.values(), (group) =>
      Object.fromEntries([
        ...keys.map((k) => [k, get(group[0], k)]),
        ...a.metrics!.map((m) => [m.name, aggregate(group, m)]),
      ]),
    );
  }
  for (const d of a.derive ?? [])
    rows = rows.map((row) => {
      if (Object.hasOwn(row, d.name)) throw Error("Column already exists: " + d.name);
      const x = get(row, d.left),
        y = typeof d.right === "number" ? d.right : get(row, d.right);
      function calculate() {
        if (x == null || y == null) return null;
        if (d.op === "days_between") return (timestamp(x) - timestamp(y)) / 86400000;
        const l = numeric(x),
          r = numeric(y);
        if (d.op === "divide" && !r) return null;
        return numeric(d.op === "divide" ? l / r : d.op === "multiply" ? l * r : d.op === "add" ? l + r : l - r);
      }
      return { ...row, [d.name]: calculate() };
    });
  if (a.sort) {
    const { field, direction } = a.sort;
    rows.forEach((r) => get(r, field));
    rows.sort((l, r) => {
      const x = get(l, field),
        y = get(r, field);
      if (x === y) return 0;
      if (x == null || y == null) return x == null ? 1 : -1;
      return (x < y ? -1 : 1) * (direction === "asc" ? 1 : -1);
    });
  }
  return rows.slice(0, a.limit);
}
