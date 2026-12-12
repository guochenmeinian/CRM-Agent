/**
 * 评测：完整跑一道题（借环境服务 → 载入题目 → 代码 agent 跑一轮 → 判分 → 释放）并返回运行记录。
 * API 的单题运行和批量评测共用。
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
import type { StepEvent, TurnResult, TurnRunner } from "./loop.js";
import { followUpMessage, promptMessages } from "../agents/react.js";
import { attrs, currentTraceId, fail, inSpan, scoreChecks, traceAttrs } from "../obs/trace.js";

export interface RunOpts {
  emit?: Emit;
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

async function runTaskInner(deps: RunDeps, task: AppWorldTask, model: ModelOption, opts: RunOpts): Promise<RunRecord> {
  const ep = new AppWorldEpisode(task, deps.pool, randomUUID().replaceAll("-", ""));
  ep.emit = opts.emit ?? null;
  const parent = opts.parent;
  const free = parent ? (opts.instruction?.trim() ?? "") : freeInstruction(task, opts.instruction);
  const replay = parent ? replayOf(parent) : [];
  let turn: TurnResult = { answer: "", error: "", steps: 0, usage: [], transcript: [], messages: [] };
  let error = "";
  let changes: TableChange[] | null = null;
  try {
    const brief = await ep.setup();
    await ep.replay(replay);
    turn = await deps.runner({
      model, messages: parent ? [followUpMessage(free)] : promptMessages(brief, free || brief.instruction),
      callTool: (name, args, t) => ep.callTool(name, args, t),
      maxSteps: deps.config.maxSteps, timeoutMs: deps.config.timeoutMs, onEvent: relay(ep),
      ...(parent ? { history: (parent.context as unknown[] | undefined) ?? [] } : {}),
    });
    error = turn.error;
    // 没交卷也照样判分：有的题只要求改对数据，不交卷的话大多数测试会失败，但记录里能看到做到哪一步。自由提问没有测试，只取交的答案
    if (free) { if (ep.handedIn) ep.answer = await ep.readAnswer(); }
    else await ep.evaluate();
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
    difficulty: task.difficulty ?? null, instruction: free || task.instruction, free: !!free,
    passed: ep.passed, completed: ep.handedIn,
    // 多轮：thread 是第一轮的 run_id。对话页的运行带上完整上下文和要重放的代码，下一轮接着用
    thread: parent ? (parent.thread || parent.run_id) : ep.id, parent: parent?.run_id ?? null,
    ...(opts.changes ? { context: turn.messages, replay } : {}),
    checks_passed: ep.checks.filter((c) => c.passed).length, checks_total: ep.checks.length,
    checks: ep.checks, answer: ep.answer || turn.answer, error, ...(changes ? { changes } : {}),
    steps: turn.steps, tool_calls: ep.calls.length, tool_errors: ep.calls.filter((c) => !c.ok).length, calls: ep.calls,
    tokens: sumTokens(turn.usage), usage: turn.usage, transcript: turn.transcript, ms: ep.elapsedMs,
    ...(turn.prompt ? { prompt: turn.prompt } : {}),
    model: model.id, cost: cost(model, turn.usage), tag: opts.tag ?? "",
    created_at: new Date().toISOString().slice(0, 19),
  };
  // 存不进去不让整批评测停下，但要喊出来
  await deps.store?.save(rec).catch((e) => console.error(`[run] ${ep.id} 记录保存失败:`, e));
  const { transcript: _t, calls: _c, usage: _u, prompt: _s, context: _x, replay: _r, ...brief } = rec;
  ep.notify({ type: "result", record: brief });
  return rec;
}
