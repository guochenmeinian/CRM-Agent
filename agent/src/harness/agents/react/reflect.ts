/**
 * 反思（react+reflect）：第一次给出答复时，把题目和这件事开始以后改过的数据摆给模型，让它检查一遍再答。
 * 改动来自镜像的 /oa/changes（和官方判分同一套比对），减掉这件事开始前已有的。
 */
import type { TableChange } from "../../../sandbox/appworld/client.js";

/** 这次改了哪些数据，给反思看：每张表一行，带几个行号 */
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

export function reflectMessage(instruction: string, changes: string): string {
  return "Before you finish, check your work once.\n\n"
    + `Task: ${instruction}\n\n`
    + `Changes made to my data so far:\n${changes}\n\n`
    + "- Did you do everything the task asks, and nothing else? Every change above should be one the task asked for.\n"
    + "- If the task asks for an answer, did you go through all pages and is <output> only the value?\n"
    + "- If the task only asks you to do something, <output> must be empty, even if you counted things along the way.\n"
    + "If something is wrong or missing, fix it with code now. Otherwise reply again with your final <output> and <message>, without a code block; the message is about the result, not about this check.\n\n";
}
