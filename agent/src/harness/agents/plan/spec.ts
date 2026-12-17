/**
 * 任务说明：规划 agent 的输出。只读子任务（read）并行跑，needs 里列出的前面的只读子任务先跑完、结果交给它；
 * 最后一个子任务（final）拿全部结果做修改并给出答案。needs 只能指向排在前面的只读子任务，所以不会成环。
 * parseSpec 从回复里取 ```json 代码块（没有就取第一个 { 到最后一个 }），检查结构，不合格时返回给模型看的错误。
 */
export interface Subtask {
  id: string;
  kind: "read" | "final";
  do: string;
  /** 要先拿到哪些只读子任务的结果（只对 read 有意义） */
  needs: string[];
}

export interface Spec {
  goal: string;
  sources: Array<{ app: string; what: string }>;
  ambiguities: string[];
  subtasks: Subtask[];
  answer: string | null;
}

export const MAX_READS = 3;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function parseSpec(reply: string): { spec: Spec } | { error: string } {
  const block = /```json\s*\n([\s\S]*?)```/.exec(reply)?.[1] ?? reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1);
  let raw: any;
  try {
    raw = JSON.parse(block);
  } catch (e) {
    return { error: `The plan is not valid JSON (${e instanceof Error ? e.message : String(e)}).` };
  }
  if (!raw || typeof raw !== "object") return { error: "The plan must be one JSON object." };
  const goal = str(raw.goal);
  if (!goal) return { error: "\"goal\" is missing." };
  if (!Array.isArray(raw.subtasks) || !raw.subtasks.length) return { error: "\"subtasks\" must be a non-empty list." };
  const subtasks: Subtask[] = [];
  for (const [i, s] of raw.subtasks.entries()) {
    const kind = s?.kind === "read" || s?.kind === "final" ? s.kind : null;
    const id = str(s?.id) || (kind === "final" ? "final" : `q${i + 1}`);
    if (!kind) return { error: `subtask ${id}: "kind" must be "read" or "final".` };
    if (!str(s?.do)) return { error: `subtask ${id}: "do" is empty.` };
    if (!/^[A-Za-z]\w{0,15}$/.test(id)) return { error: `subtask id "${id}" must be a short identifier like q1.` };
    if (subtasks.some((x) => x.id === id)) return { error: `subtask id "${id}" is used twice.` };
    const needs = kind === "read" && Array.isArray(s.needs) ? [...new Set<string>(s.needs.map(str).filter(Boolean))] : [];
    const bad = needs.find((n) => !subtasks.some((x) => x.id === n && x.kind === "read"));
    if (bad) return { error: `subtask ${id}: "needs" may only list read subtasks that come before it ("${bad}" does not).` };
    subtasks.push({ id, kind, do: str(s.do), needs });
  }
  const finals = subtasks.filter((s) => s.kind === "final");
  if (finals.length !== 1 || subtasks.at(-1)!.kind !== "final") return { error: "There must be exactly one \"final\" subtask, and it must be last." };
  if (subtasks.length - 1 > MAX_READS) return { error: `At most ${MAX_READS} "read" subtasks.` };
  const sources = Array.isArray(raw.sources)
    ? raw.sources.map((x: any) => ({ app: str(x?.app), what: str(x?.what) })).filter((x: { app: string; what: string }) => x.app || x.what) : [];
  const ambiguities = Array.isArray(raw.ambiguities) ? raw.ambiguities.map(str).filter(Boolean) : [];
  const answer = raw.answer == null || str(raw.answer) === "" || str(raw.answer).toLowerCase() === "null" ? null : str(raw.answer);
  return { spec: { goal, sources, ambiguities, subtasks, answer } };
}

/** 给子 agent 看的说明摘要（不含子任务列表本身）；只读子任务不看"答案"那一行，免得和"把查到的放进 <output>"打架 */
export function specBrief(spec: Spec, o: { answer?: boolean } = {}): string {
  const lines = [`Goal: ${spec.goal}`];
  if (spec.sources.length) lines.push("Where to look:", ...spec.sources.map((s) => `- ${s.app}: ${s.what}`));
  if (spec.ambiguities.length) lines.push("Watch out:", ...spec.ambiguities.map((a) => `- ${a}`));
  if (o.answer !== false) lines.push(`Expected answer: ${spec.answer ?? "none (the task only asks to do something; leave <output> empty)"}`);
  return lines.join("\n");
}
