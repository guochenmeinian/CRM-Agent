/**
 * 执行 agent（data agent）：在 AppWorld 的应用里写代码办一件事，办完给出答案和一句话。
 *
 * 和官方 ReAct（agents/react.ts）的区别只在“怎么结束”，写代码那部分一样：
 *   提示词  prompts/data_agent.txt：由官方模板改出来，只改了两处——示范题最后一步不调 complete_task，
 *           改成给出 <output>23</output><message>…</message>；注意事项 D 换成这套结束格式。其余一字不差。
 *   一步    回复里有 ```python 代码块就执行第一个（同官方），输出作为下一条消息。
 *   结束    回复里没有代码块 = 最后的答复：
 *             <output>  给评测用的答案（不需要答案就空着），评测时由 episode.submit 写进当前任务再判分；
 *             <message> 给人看的一句话（对话里交给调度 agent 转述）。
 *           第一次给出答复时先反思一次：把题目和这次改过的数据摆给它，对了就原样再答一遍，不对就接着写代码改。
 *   不需要知道 active task / complete_task 这些 AppWorld 的约定，所以对话和评测用的是同一个 agent。
 */
import { readFileSync } from "node:fs";
import type { ActFn } from "../harness/loop.js";
import type { TableChange } from "../sandbox/appworld/client.js";
import { PROMPTS, extractCode, outputMessage } from "./react.js";

export const DATA_TEMPLATE = readFileSync(`${PROMPTS}data_agent.txt`, "utf-8").trimStart();

export interface Final { output: string; message: string }

/** 最后的答复 → 两段；没写标签时整段当作 message */
export function parseFinal(text: string): Final {
  const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)(?:</${name}>|$)`).exec(text)?.[1].trim();
  const output = tag("output");
  const message = tag("message");
  if (output === undefined && message === undefined) return { output: "", message: text.trim() };
  return { output: output ?? "", message: message ?? "" };
}

/**
 * <output> 的文字 → 交给判分的值：等同于模型调 complete_task(answer=...) 时传的参数。
 * 空 = None；是合法 JSON（数字、带引号的字符串、列表、null）就按 JSON 取；否则就是那段字符串。
 * 官方判分会再做一次归一化（answer_to_text：去引号、"7909.0" 和 7909 视为相同、文字数字转数字）。
 */
export function answerValue(output: string): unknown {
  const t = output.trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { return t; }
}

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
 * 新增/删除的行看 id，修改的行看 id 和改后的值。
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
    + "If something is wrong or missing, fix it with code now. Otherwise reply again with your final <output> and <message>, without a code block; the message is about the result, not about this check.\n\n";
}

export interface DataAgentOpts {
  instruction: string;
  /** 读这次改了哪些数据；不给就不反思 */
  changes?: () => Promise<TableChange[]>;
  /** 最后的答复（反思之后的那一次） */
  onFinal: (f: Final) => void;
}

export function dataAct(o: DataAgentOpts): ActFn {
  let reflected = !o.changes;
  let ran = 0;
  return async (reply, { call }) => {
    const { code, content } = extractCode(reply);
    if (/```python\n/.test(content)) {
      ran += 1;
      const r = await call("execute", { code });
      // 代码里自己调了 complete_task 也算结束（提示词没教，但文档里查得到）
      return { content: `${content}\n\n`, ...(r.terminate ? { done: true } : { next: outputMessage(r.text) }) };
    }
    if (!reflected && ran > 0) {
      reflected = true;
      const changes = await o.changes!().catch(() => []);
      return { next: reflectMessage(o.instruction, changesBrief(changes)) };
    }
    o.onFinal(parseFinal(reply));
    return { done: true };
  };
}
