/**
 * plan：规划 agent 先把任务写成说明（spec.ts），再分给几个子 agent。
 *
 *   规划     一次模型调用，不写代码，输出 JSON 说明：目标、去哪查、容易读错的词、子任务；不合格就把错误交回去重写一次
 *   只读子任务  并行跑，每个是一个新上下文的 react agent，"Task:" 换成自己那一部分；只查不改，变量名带子任务 id 前缀
 *            （几个子 agent 共用一个 IPython）；最后的 <output> 是查到的事实。needs 里的子任务先跑完，结果写进它的任务里
 *   结果表    每个只读子任务一行：做什么、<output>、出错没有。只把这张表交给最后一个子 agent，不传各自的推理过程
 *   最后子任务  拿说明和结果表，做全部修改、给出答案，它的 <output>/<message> 就是这次的答复
 *
 * 说明写不出来（两次都不合格）就退回成一个 react agent 直接做原题。代码执行在 episode 里排队，几个子 agent 不会同时执行。
 */
import type { TaskBrief } from "../../../sandbox/appworld/client.js";
import type { ActFn } from "../../loop.js";
import { readPrompt, renderPrompt, textToMessages } from "../shared.js";
import type { Final } from "../react/index.js";
import { parseSpec, specBrief, type Spec, type Subtask } from "./spec.js";

export { parseSpec, specBrief, type Spec, type Subtask } from "./spec.js";

const PLANNER_TEMPLATE = readPrompt("planner.txt");

export const plannerMessages = (brief: TaskBrief, instruction: string) =>
  textToMessages(renderPrompt(brief, `Current date and time: ${brief.datetime}\nTask: ${instruction}`, PLANNER_TEMPLATE));

/** 规划 agent：解析出说明就结束；不合格把错误交回去重写，最多重写一次 */
export function plannerAct(onSpec: (s: Spec) => void): ActFn {
  let tries = 0;
  return async (reply) => {
    const r = parseSpec(reply);
    if ("spec" in r) { onSpec(r.spec); return { done: true }; }
    if (tries++ >= 1) return { done: true };
    return { next: `${r.error} Reply again with only the corrected JSON plan in a \`\`\`json code block.` };
  };
}

export interface BoardRow {
  id: string;
  do: string;
  output: string;
  /** 子 agent 没给出答复（出错、到步数上限）时的原因 */
  error: string;
}

/** 结果表渲染成给最后一个子 agent 看的文字 */
export function renderBoard(rows: BoardRow[]): string {
  if (!rows.length) return "";
  return rows.map((r) => `- ${r.id} (${r.do}):\n  ${r.error ? `not found: ${r.error}` : r.output || "(empty)"}`).join("\n");
}

export function readInstruction(task: string, spec: Spec, sub: Subtask, deps: BoardRow[] = []): string {
  return `You are one of several agents working on my task: "${task}"\n\n${specBrief(spec, { answer: false })}\n\n`
    + (deps.length ? `Other agents already found (use these, do not look them up again):\n${renderBoard(deps)}\n\n` : "")
    + `Your part (${sub.id}), and only this part: ${sub.do}\n\n`
    + `Rules for your part: only read. Do not create, change, send, like, download or delete anything. `
    + `Other agents share this Python session, so start every variable name you create with "${sub.id}_". `
    + `When done, put what you found in <output> as compact JSON (ids, names, emails, amounts, dates — exactly what your part asks for) `
    + `and a one-line summary in <message>.`;
}

export function finalInstruction(task: string, spec: Spec, sub: Subtask, rows: BoardRow[]): string {
  const board = renderBoard(rows);
  return `${task}\n\nPlan made for this task:\n${specBrief(spec)}\n\n`
    + (board ? `Other agents already looked these up (use them; look up again only what is missing or looks wrong):\n${board}\n\n` : "")
    + `Your part: ${sub.do}\n\nDo it as usual in the Python session: read API docs, log in with my credentials from the supervisor app, `
    + `and write code step by step. The facts above are inputs, not work already done.`;
}

/** 一个子 agent 跑完的结果 */
export interface SubOutcome { final: Final | null; error: string }

export interface PlanRun { spec: Spec | null; board: BoardRow[]; final: Final | null; error: string }

/**
 * 跑一次 plan：plan() 跑规划 agent 拿说明；sub(id, instruction) 跑一个子 agent（react）。
 * 只读子任务各自一个 Promise，先等 needs 里的 Promise 再跑，没有依赖的同时开始。
 * 拿不到说明就 sub("final", 原题)，等同于 react。
 */
export async function runPlan(task: string, o: {
  plan: () => Promise<Spec | null>;
  sub: (id: string, instruction: string) => Promise<SubOutcome>;
}): Promise<PlanRun> {
  const spec = await o.plan();
  if (!spec) {
    const r = await o.sub("final", task);
    return { spec: null, board: [], final: r.final, error: r.error };
  }
  const reads = spec.subtasks.filter((s) => s.kind === "read");
  const last = spec.subtasks.at(-1)!;
  const rows = new Map<string, Promise<BoardRow>>();
  for (const s of reads) {
    rows.set(s.id, Promise.all(s.needs.map((n) => rows.get(n)!)).then(async (deps): Promise<BoardRow> => {
      const r = await o.sub(s.id, readInstruction(task, spec, s, deps));
      return { id: s.id, do: s.do, output: r.final?.output ?? "", error: r.final ? "" : r.error || "stopped before giving a final reply" };
    }));
  }
  const board = await Promise.all(reads.map((s) => rows.get(s.id)!));
  const r = await o.sub(last.id, finalInstruction(task, spec, last, board));
  return { spec, board, final: r.final, error: r.error };
}
