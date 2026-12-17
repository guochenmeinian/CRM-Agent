/**
 * 跑一次（借环境服务 → 载入这道题的世界 → agent → 判分或回复 → 释放）并返回运行记录。API 的单题运行、对话和批量评测共用。
 *
 *   评测  题面直接交给执行 agent（agents/react/，plan 变体先规划再分给子 agent，agents/plan/）；它最后给出的 <output> 由 episode.submit 写进当前任务（评测适配器），
 *         再跑官方判分。--agent 选变体（agents/index.ts），official 是照搬的官方 ReAct（自己调 complete_task），作基线。
 *   对话  调度 agent（agents/orchestrator/）和用户说话，要操作应用时把任务发给执行 agent，一个任务一个干净的上下文。
 *         不判分。下一轮接着调度 agent 的上下文说；世界靠重放之前执行过的代码接上。
 */
import { randomUUID } from "node:crypto";
import type { Config } from "../config.js";
import { cost, type ModelOption, type Usage } from "../models.js";
import { AppWorldEpisode } from "../sandbox/appworld/episode.js";
import type { TableChange, TaskBrief } from "../sandbox/appworld/client.js";
import type { EnvPool } from "../sandbox/appworld/pool.js";
import { scenarioOf, type AppWorldTask } from "../sandbox/appworld/tasks.js";
import type { Emit, ToolCall } from "../sandbox/types.js";
import type { RunRecord, RunStore } from "../store/runs.js";
import type { StepEvent, TranscriptItem, TurnRequest, TurnResult, TurnRunner } from "./loop.js";
import { proseOf } from "./agents/shared.js";
import { officialAct, officialMessages } from "./agents/official/index.js";
import { answerValue, reactAct, reactMessages, type Final } from "./agents/react/index.js";
import { orchestratorAct, orchestratorPrompt, type TaskOutcome } from "./agents/orchestrator/index.js";
import { plannerAct, plannerMessages, runPlan, type BoardRow, type Spec } from "./agents/plan/index.js";
import { AGENTS, DEFAULT_AGENT, isAgent, type AgentName } from "./agents/index.js";
import { attrs, currentTraceId, fail, inSpan, scoreChecks, traceAttrs } from "../obs/trace.js";


export interface RunOpts {
  emit?: Emit;
  /** 评测用哪个执行 agent（agents/index.ts 的变体），默认 react */
  agent?: AgentName;
  tag?: string;
  /** 自己写的指令：在这道题的世界里（同一个人、同一份数据）问别的。和原题不同就不判分 */
  instruction?: string;
  /** 顺便取这一轮改了哪些数据（对话页要看，批量评测不取） */
  changes?: boolean;
  /** 多轮对话：接着这次运行往下说（同一个世界、同一份上下文）。跟进的每一轮都不判分 */
  parent?: RunRecord;
  /** 运行 id（不给就生成）；Langfuse 的 session 要在开始前知道它 */
  id?: string;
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
export function runTask(deps: RunDeps, task: AppWorldTask, model: ModelOption, o: RunOpts = {}): Promise<RunRecord> {
  const opts = { ...o, id: o.id ?? randomUUID().replaceAll("-", "") };
  return inSpan("eval", traceAttrs({
    // 一个评测批次（tag）在 Langfuse 里是一个 session，批次里每道题一条 trace
    // 网页上的运行：一段对话一个 session（题目页的一次运行自成一段）
    name: "eval", sessionId: opts.tag === "ui" ? `chat:${opts.parent ? opts.parent.thread || opts.parent.run_id : opts.id}` : opts.tag ? `eval:${opts.tag}` : undefined, userId: task.supervisor.email || undefined,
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

/** 题面信息直接从题库取（和 /initialize 返回的一样），调度 agent 不用等环境 */
const briefOf = (t: AppWorldTask): TaskBrief => ({ task_id: t.task_id, instruction: t.instruction, supervisor: t.supervisor, datetime: t.datetime });

/** 调度 agent 最多来回几步（每步可以发好几个任务） */
const ORCHESTRATOR_STEPS = 8;

async function runTaskInner(deps: RunDeps, task: AppWorldTask, model: ModelOption, opts: RunOpts): Promise<RunRecord> {
  const ep = new AppWorldEpisode(task, deps.pool, opts.id ?? randomUUID().replaceAll("-", ""));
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
  /** plan：每件事的说明和结果表 */
  const plans: Array<{ instruction: string; spec: Spec | null; board: BoardRow[] }> = [];
  // 一段对话开始以后执行 agent 就定了：跟进沿用第一轮的
  const variant: AgentName = (parent?.executor && isAgent(parent.executor) ? parent.executor : opts.agent) ?? DEFAULT_AGENT;
  const agent = free ? "orchestrator" : variant;
  const common = (): Pick<TurnRequest, "model" | "callTool" | "maxSteps" | "timeoutMs" | "onEvent" | "counter"> => ({
    model, callTool: (name, args, t) => ep.callTool(name, args, t),
    maxSteps: deps.config.maxSteps, timeoutMs: deps.config.timeoutMs, onEvent: relay(ep), counter,
  });
  const keep = (t: TurnResult) => { usage.push(...t.usage); steps += t.steps; if (t.prompt && !prompt) prompt = t.prompt; };

  // 借环境、载入世界、重放之前几轮的代码。对话里只在第一次发任务时才做：打招呼、问前文这类话不需要环境
  let ready: Promise<TaskBrief> | null = null;
  const env = () => (ready ??= ep.setup().then(async (b) => { await ep.replay(replay); return b; }));

  type Exec = { turn: Pick<TurnResult, "steps" | "error">; final: Final | null };

  /** 执行 agent（react）做一件事；sub 是 plan 里的子任务 id */
  const runData = async (instruction: string, n?: number, sub?: string): Promise<Exec> => {
    const brief = await env();
    let final: Final | null = null;
    const turn = await deps.runner({
      ...common(), name: sub ? `sub ${sub}` : "data agent", messages: reactMessages(brief, instruction),
      act: reactAct({ onFinal: (f) => { final = f; }, nudges: 2 }),
    });
    keep(turn);
    transcript.push(...turn.transcript.map((x) => ({ ...x, agent: sub ? "sub" : "data", ...(sub ? { sub } : {}), ...(n ? { task: n } : {}) })));
    return { turn, final };
  };

  /** plan：规划 agent 写说明，子 agent 们按说明做（agents/plan/） */
  const runPlanned = async (instruction: string, n?: number): Promise<Exec> => {
    const brief = await env();
    const s0 = steps;
    const r = await runPlan(instruction, {
      plan: async () => {
        let spec: Spec | null = null;
        const t = await deps.runner({ ...common(), name: "planner", messages: plannerMessages(brief, instruction), act: plannerAct((s) => { spec = s; }) });
        keep(t);
        transcript.push(...t.transcript.map((x) => ({ ...x, agent: "planner", ...(n ? { task: n } : {}) })));
        return spec;
      },
      sub: async (id, text) => {
        const { turn, final } = await runData(text, n, id);
        return { final, error: turn.error };
      },
    });
    plans.push({ instruction, spec: r.spec, board: r.board });
    return { turn: { steps: steps - s0, error: r.error }, final: r.final };
  };
  /** 评测和对话里，执行 agent 按变体选 */
  const runExec = AGENTS[variant].plan ? runPlanned : runData;

  /** 对话里选了官方 ReAct：它用 complete_task 交卷，交的答案当 <output>，最后说的话当 <message> */
  const runOfficial = async (instruction: string, n: number): Promise<Exec> => {
    const brief = await env();
    const turn = await deps.runner({ ...common(), name: "official agent", messages: officialMessages(brief, instruction), act: officialAct() });
    keep(turn);
    transcript.push(...turn.transcript.map((x) => ({ ...x, agent: "data", task: n })));
    const output = ep.handedIn ? await ep.readAnswer() : "";
    return { turn, final: turn.error ? null : { output, message: proseOf(turn.answer) || output } };
  };

  try {
    if (free) {
      // 对话：调度 agent 接着上一轮的上下文说；它发的每个任务在 act 里交给执行 agent，执行 agent 的记录插在发任务的那一步后面
      const nested: TranscriptItem[][] = [];
      let k = 0;
      const turn = await deps.runner({
        ...common(), name: "orchestrator", systemPrompt: orchestratorPrompt(briefOf(task)), maxSteps: ORCHESTRATOR_STEPS,
        timeoutMs: deps.config.timeoutMs * 3, messages: [{ role: "user", content: free }],
        ...(parent ? { history: (parent.context as unknown[] | undefined) ?? [] } : {}),
        act: async (reply, ctx) => {
          const at = k++;
          const mark = transcript.length;
          const a = await orchestratorAct(async (instruction) => {
            await env();
            await ep.retask(instruction);     // AppWorld 的“当前任务”跟着换，执行 agent 查到的就是这件事
            const { turn: t, final } = AGENTS[variant].official ? await runOfficial(instruction, tasks.length + 1) : await runExec(instruction, tasks.length + 1);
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
    } else if (AGENTS[variant].official) {
      const brief = await env();
      const turn = await deps.runner({ ...common(), name: "agent", messages: officialMessages(brief, brief.instruction), act: officialAct() });
      keep(turn);
      transcript = turn.transcript;
      error = turn.error;
      answer = proseOf(turn.answer);
    } else {
      // 评测：执行 agent 做题，它给出的 <output> 经评测适配器写进当前任务，然后照常判分
      const { turn, final } = await runExec((await env()).instruction);
      error = turn.error;
      if (final) {
        await ep.submit(answerValue(final.output));
        message = final.message;
      }
    }
    if (!free) await ep.evaluate();
    // 这一轮没借环境（没发任务）：数据和上一轮结束时一样，改动沿用上一轮的
    if (opts.changes) changes = ready ? await ep.readChanges() : ((parent?.changes as TableChange[] | undefined) ?? []);
  } catch (e) {
    console.error(`[run] ${ep.id} failed:`, e);
    error = error || errText(e).slice(0, 500);
  } finally {
    await ep.teardown();
  }
  if (error) ep.notify({ type: "error", message: error });
  const rec: RunRecord = {
    run_id: ep.id, task_id: task.task_id, scenario: scenarioOf(task.task_id), split: task.split,
    difficulty: task.difficulty ?? null, instruction: free || task.instruction, free: !!free, agent, ...(free ? { executor: variant } : {}),
    ...(currentTraceId() ? { trace_id: currentTraceId() } : {}),
    passed: ep.passed, completed: ep.handedIn,
    // 多轮：thread 是第一轮的 run_id。对话页的运行带上调度 agent 的上下文和要重放的代码，下一轮接着用
    thread: parent ? (parent.thread || parent.run_id) : ep.id, parent: parent?.run_id ?? null,
    ...(opts.changes ? { context, replay } : {}),
    checks_passed: ep.checks.filter((c) => c.passed).length, checks_total: ep.checks.length,
    // 评测的答案是交给判分的值（读回来的），对话的答案是调度 agent 给用户的回复
    checks: ep.checks, answer: free ? answer : ep.answer || message || answer, error, ...(changes ? { changes } : {}),
    ...(message ? { message } : {}), ...(tasks.length ? { tasks } : {}), ...(plans.length ? { plans } : {}),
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
