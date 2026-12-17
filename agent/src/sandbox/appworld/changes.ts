/**
 * 这次改了哪些数据：镜像的 /oa/changes（和官方判分同一套比对）给出每张表的新增、修改、删除，
 * 这里减掉某个时刻之前已有的改动，再压成每张表一行给模型看。核对 agent 用它对照题目检查改动范围。
 */
import type { TableChange } from "./client.js";

/** 这次改了哪些数据，给模型看：每张表一行，带几个行号 */
export function changesBrief(changes: TableChange[]): string {
  if (!changes.length) return "No data has been changed.";
  return changes.map((c) => {
    const parts = (["added", "updated", "removed"] as const).filter((k) => c.counts[k]).map((k) => `${c.counts[k]} ${k}`);
    const ids = [...c.updated.map((u) => `${u.id} (${u.fields.join(", ")})`), ...c.added.map((r) => String(r.id ?? "")), ...c.removed.map((r) => String(r.id ?? ""))]
      .filter(Boolean).slice(0, 6);
    return `- ${c.model}: ${parts.join(", ")}${ids.length ? `; ids ${ids.join(", ")}` : ""}`;
  }).join("\n");
}

/**
 * now 相对 base 多出来的改动（对话里前面几轮、前面几个任务的改动不算这件事的）。按行比：
 * 新增/删除的行看 id，修改的行看 id 和改后的值。前面新增的行这次又被改了，在两边都还是"新增"，
 * 所以同一个 id 的新增行再比内容，变了就记成修改，带上改了哪些字段。
 */
export function changesSince(base: TableChange[], now: TableChange[]): TableChange[] {
  const key = (x: unknown) => JSON.stringify(x);
  const out: TableChange[] = [];
  for (const c of now) {
    const b = base.find((x) => x.model === c.model);
    const had = (rows: Array<Record<string, unknown>> = []) => new Set(rows.map((r) => key(r.id)));
    const added = c.added.filter((r) => !had(b?.added).has(key(r.id)));
    const removed = c.removed.filter((r) => !had(b?.removed).has(key(r.id)));
    const before = new Map((b?.updated ?? []).map((u) => [u.id, key(u.after)]));
    const updated = c.updated.filter((u) => before.get(u.id) !== key(u.after));
    const earlier = new Map((b?.added ?? []).map((r) => [key(r.id), r]));
    for (const r of c.added) {
      const old = earlier.get(key(r.id));
      if (!old) continue;
      const fields = [...new Set([...Object.keys(old), ...Object.keys(r)])].filter((f) => key(old[f]) !== key(r[f])).sort();
      if (fields.length) updated.push({ id: r.id as number, fields,
        before: Object.fromEntries(fields.map((f) => [f, old[f]])), after: Object.fromEntries(fields.map((f) => [f, r[f]])) });
    }
    if (added.length || removed.length || updated.length)
      out.push({ model: c.model, counts: { added: added.length, updated: updated.length, removed: removed.length }, added, updated, removed });
  }
  return out;
}
