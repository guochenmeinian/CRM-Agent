/**
 * 跑一次（借环境服务 → 载入这道题的世界 → agent → 判分或回复 → 释放）并返回运行记录。API 的单题运行、对话和批量评测共用。
 *
 *   评测  题面直接交给执行 agent（agents/data.ts）；它最后给出的 <output> 由 episode.submit 写进当前任务（评测适配器），
 *         再跑官方判分。--agent react 换成照搬的官方 ReAct（自己调 complete_task），作基线对比。
 *   对话  调度 agent（agents/orchestrator.ts）和用户说话，要操作应用时把任务发给执行 agent，一个任务一个干净的上下文。
 *         不判分。下一轮接着调度 agent 的上下文说；世界靠重放之前执行过的代码接上。
 */
import { randomUUID } from "node:crypto";
import type { Config } from "../config.js";
import { cost, type ModelOption, type Usage } from "../models.js";
import { AppWorldEpisode } from "../sandbox/appworld/episode.js";
import type { TableChange } from "../sandbox/appworld/client.js";
import type { EnvPool } from "../sandbox/appworld/pool.js";
import { scenarioOf, type AppWorldTask } from "../sandbox/appworld/tasks.js";
import type { Emit, ToolCall } from "../sandbox/types.js";
import type { RunRecord, RunStore } from "../store/runs.js";
import type { StepEvent, TranscriptItem, TurnRequest, TurnResult, TurnRunner } from "./loop.js";
import { promptMessages, proseOf, reactAct } from "../agents/react.js";
import { DATA_TEMPLATE, answerValue, changesSince, dataAct, type Final } from "../agents/data.js";
import { orchestratorAct, orchestratorPrompt, type TaskOutcome } from "../agents/orchestrator.js";
import { attrs, currentTraceId, fail, inSpan, scoreChecks, traceAttrs } from "../obs/trace.js";

/** 评测用哪个 agent：data = 我们的执行 agent（默认），react = 官方 ReAct 基线 */
export type AgentKind = "data" | "react";

export interface RunOpts {
  emit?: Emit;
  agent?: AgentKind;
  tag?: string;
  /** 自己写的指令：在这道题的世界里（同一个人、同一份数据）问别的。和原题不同就不判分 */
  instruction?: string;
  /** 顺便取这一轮改了哪些数据（对话页要看，批量评测不取） */
  changes?: boolean;
  /** 多轮对话：接着这次运行往下说（同一个世界、同一份上下文）。跟进的每一轮都不判分 */
  parent?: RunRecord;
}

/** 接着 parent 说之前要在新世界里重放的代码：parent 之前几轮的，加上 parent 自己这一轮的 */
export const replayOf = (parent: RunRecord): string[] => [
  ...((parent.replay as string[] | undefined) ?? []),
  ...((parent.calls as ToolCall[] | undefined) ?? []).filter((c) => typeof c.args?.code === "string").map((c) => c.args.code as string),
];

/** 指令和原题不同 = 自由提问 */
export const freeInstruction = (task: AppWorldTask, instruction?: string) =>
  instruction?.trim() && instruction.trim() !== task.instruction.trim() ? instruction.trim() : "";

export const sumTokens = (usage: Usage[]) => ({
  prompt: usage.reduce((a, u) => a + u.prompt, 0),
  cache_read: usage.reduce((a, u) => a + u.cache_read, 0),
  output: usage.reduce((a, u) => a + u.output, 0),
});

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 模型调用事件转给前端：直接透传 */
export const relay = (ep: AppWorldEpisode) => (e: StepEvent) => ep.notify(e as unknown as Record<string, unknown>);

export interface RunDeps {
  config: Config;
  pool: EnvPool;
  runner: TurnRunner;
  store?: RunStore;
}

/** 异常不外抛，记在 record.error。一道题一条 trace（名字 eval，标签是数据集划分、模型、评测批次）。 */
export function runTask(deps: RunDeps, task: AppWorldTask, model: ModelOption, opts: RunOpts = {}): Promise<RunRecord> {
  return inSpan("eval", traceAttrs({
    // 一个评测批次（tag）在 Langfuse 里是一个 session，批次里每道题一条 trace
    name: "eval", sessionId: opts.tag ? `eval:${opts.tag}` : undefined, userId: task.supervisor.email || undefined,
    tags: ["eval", task.split, model.id, opts.tag ?? ""], input: freeInstruction(task, opts.instruction) || task.instruction,
    metadata: { task_id: task.task_id, split: task.split, difficulty: task.difficulty },
  }), async (span) => {
    const rec = await runTaskInner(deps, task, model, opts);
    span.setAttributes(attrs({ "langfuse.trace.output": rec.answer || rec.error, "langfuse.trace.metadata.run_id": rec.run_id,
      "oa.passed": rec.passed, "oa.checks_passed": rec.checks_passed, "oa.checks_total": rec.checks_total }));
    if (rec.error) fail(span, rec.error);
    void scoreChecks(currentTraceId(), rec.passed, rec.checks);
    return rec;
  });
}

/** 调度 agent 最多来回几步（每步可以发好几个任务） */
const ORCHESTRATOR_STEPS = 8;

async function runTaskInner(deps: RunDeps, task: AppWorldTask, model: ModelOption, opts: RunOpts): Promise<RunRecord> {
  const ep = new AppWorldEpisode(task, deps.pool, randomUUID().replaceAll("-", ""));
  ep.emit = opts.emit ?? null;
  const parent = opts.parent;
  const free = parent ? (opts.instruction?.trim() ?? "") : freeInstruction(task, opts.instruction);
  const replay = parent ? replayOf(parent) : [];
  const counter = { n: 0 };                 // 整次运行一套步号
  const usage: Usage[] = [];
  let transcript: TranscriptItem[] = [];
  let context: unknown[] = [];
  let prompt = "";
  let answer = "";
  let message = "";
  let steps = 0;
  let error = "";
  let changes: TableChange[] | null = null;
  const tasks: TaskOutcome[] = [];
  const agent = free ? "orchestrator" : opts.agent ?? "data";
  const common = (): Pick<TurnRequest, "model" | "callTool" | "maxSteps" | "timeoutMs" | "onEvent" | "counter"> => ({
    model, callTool: (name, args, t) => ep.callTool(name, args, t),
    maxSteps: deps.config.maxSteps, timeoutMs: deps.config.timeoutMs, onEvent: relay(ep), counter,
  });
  const keep = (t: TurnResult) => { usage.push(...t.usage); steps += t.steps; if (t.prompt && !prompt) prompt = t.prompt; };

  /** 执行 agent 做一件事；反思时只看这件事开始以后改过的数据 */
  const runData = async (instruction: string, n?: number): Promise<{ turn: TurnResult; final: Final | null }> => {
    const brief = ep.brief!;
    const base = await ep.readChanges();
    let final: Final | null = null;
    const turn = await deps.runner({
      ...common(), name: "data agent", messages: promptMessages(brief, instruction, DATA_TEMPLATE),
      act: dataAct({ instruction, changes: async () => changesSince(base, await ep.readChanges()), onFinal: (f) => { final = f; } }),
    });
    keep(turn);
    transcript.push(...turn.transcript.map((x) => ({ ...x, agent: "data", ...(n ? { task: n } : {}) })));
    return { turn, final };
  };

  try {
    const brief = await ep.setup();
    await ep.replay(replay);
    if (free) {
      // 对话：调度 agent 接着上一轮的上下文说；它发的每个任务在 act 里交给执行 agent，执行 agent 的记录插在发任务的那一步后面
      const nested: TranscriptItem[][] = [];
      let k = 0;
      const turn = await deps.runner({
        ...common(), name: "orchestrator", systemPrompt: orchestratorPrompt(brief), maxSteps: ORCHESTRATOR_STEPS,
        timeoutMs: deps.config.timeoutMs * 3, messages: [{ role: "user", content: free }],
        ...(parent ? { history: (parent.context as unknown[] | undefined) ?? [] } : {}),
        act: async (reply, ctx) => {
          const at = k++;
          const mark = transcript.length;
          const a = await orchestratorAct(async (instruction) => {
            await ep.retask(instruction);     // AppWorld 的“当前任务”跟着换，执行 agent 查到的就是这件事
            const { turn: t, final } = await runData(instruction, tasks.length + 1);
            const o: TaskOutcome = { instruction, output: final?.output ?? "", message: final?.message ?? "", steps: t.steps,
              error: t.error || (final ? "" : "stopped before giving a final reply") };
            tasks.push(o);
            return o;
          })(reply, ctx);
          nested[at] = transcript.splice(mark);
          return a;
        },
      });
      error = turn.error;
      usage.unshift(...turn.usage);
      steps += turn.steps;
      let a = 0;
      transcript = turn.transcript.flatMap((x) => (x.role === "assistant"
        ? [{ ...x, agent: "orchestrator" }, ...(nested[a++] ?? [])] : [{ ...x, agent: "orchestrator" }]));
      prompt = [turn.prompt, prompt].filter(Boolean).join("\n\n");
      context = turn.messages;
      answer = turn.error ? "" : turn.answer;
    } else if (agent === "react") {
      const turn = await deps.runner({ ...common(), name: "agent", messages: promptMessages(brief, brief.instruction), act: reactAct() });
      keep(turn);
      transcript = turn.transcript;
      error = turn.error;
      answer = proseOf(turn.answer);
    } else {
      // 评测：执行 agent 做题，它给出的 <output> 经评测适配器写进当前任务，然后照常判分
      const { turn, final } = await runData(brief.instruction);
      error = turn.error;
      if (final) {
        await ep.submit(answerValue(final.output));
        message = final.message;
      }
    }
    if (!free) await ep.evaluate();
    if (opts.changes) changes = await ep.readChanges();
  } catch (e) {
    console.error(`[run] ${ep.id} failed:`, e);
    error = error || errText(e).slice(0, 500);
  } finally {
    await ep.teardown();
  }
  if (error) ep.notify({ type: "error", message: error });
  const rec: RunRecord = {
    run_id: ep.id, task_id: task.task_id, scenario: scenarioOf(task.task_id), split: task.split,
    difficulty: task.difficulty ?? null, instruction: free || task.instruction, free: !!free, agent,
    passed: ep.passed, completed: ep.handedIn,
    // 多轮：thread 是第一轮的 run_id。对话页的运行带上调度 agent 的上下文和要重放的代码，下一轮接着用
    thread: parent ? (parent.thread || parent.run_id) : ep.id, parent: parent?.run_id ?? null,
    ...(opts.changes ? { context, replay } : {}),
    checks_passed: ep.checks.filter((c) => c.passed).length, checks_total: ep.checks.length,
    // 评测的答案是交给判分的值（读回来的），对话的答案是调度 agent 给用户的回复
    checks: ep.checks, answer: free ? answer : ep.answer || message || answer, error, ...(changes ? { changes } : {}),
    ...(message ? { message } : {}), ...(tasks.length ? { tasks } : {}),
    steps, tool_calls: ep.calls.length, tool_errors: ep.calls.filter((c) => !c.ok).length, calls: ep.calls,
    tokens: sumTokens(usage), usage, transcript, ms: ep.elapsedMs,
    ...(prompt ? { prompt } : {}),
    model: model.id, cost: cost(model, usage), tag: opts.tag ?? "",
    created_at: new Date().toISOString().slice(0, 19),
  };
  // 存不进去不让整批评测停下，但要喊出来
  await deps.store?.save(rec).catch((e) => console.error(`[run] ${ep.id} 记录保存失败:`, e));
  const { transcript: _t, calls: _c, usage: _u, prompt: _s, context: _x, replay: _r, ...brief } = rec;
  ep.notify({ type: "result", record: brief });
  return rec;
}
