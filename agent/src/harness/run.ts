/**
 * Execute a single official CRMArena-Pro task (or an interactive ad-hoc SOQL/SOSL session)
 * via LangGraph + ChatEnv / InteractiveChatEnv + official Evaluator. Free chat runs the same agent and prompt.
 */
import { randomUUID } from "node:crypto";
import type { Config } from "../config.js";
import { cost, type ModelOption, type Usage } from "../models.js";
import { attrs, currentTraceId, fail, inSpan, postRewardScore, traceAttrs } from "../obs/trace.js";
import type { CrmTask, EvalMode } from "../sandbox/crm/tasks.js";
import type { Emit, ToolCall } from "../sandbox/types.js";
import type { RunRecord, RunStore } from "../store/runs.js";
import { HARNESS } from "./types.js";
import { runAgent } from "../agent/runner.js";
import type { FuzzyReward, HarnessRunner } from "./types.js";

export interface TranscriptItem {
  role: string;
  text: string;
}

export interface RunOpts {
  emit?: Emit;
  tag?: string;
  evalMode?: EvalMode;
  privacyAwarePrompt?: boolean;
  instruction?: string;
  parent?: RunRecord;
  id?: string;
  extensions?: boolean;
}

export const freeInstruction = (task: CrmTask, instruction?: string) =>
  instruction?.trim() && instruction.trim() !== task.query.trim() ? instruction.trim() : "";

export const sumTokens = (usage: Usage[]) => ({
  prompt: usage.reduce((a, u) => a + u.prompt, 0),
  cache_read: usage.reduce((a, u) => a + u.cache_read, 0),
  output: usage.reduce((a, u) => a + u.output, 0),
});

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface RunDeps {
  config: Config;
  store?: RunStore;
  exec?: HarnessRunner;
}

export function scoreOfReward(reward: number | FuzzyReward | null | undefined): number {
  if (reward == null) return 0;
  if (typeof reward === "number") return Number(reward) || 0;
  if (typeof reward === "object" && typeof reward.f1 === "number") return reward.f1;
  return 0;
}

export function runTask(deps: RunDeps, task: CrmTask, model: ModelOption, o: RunOpts = {}): Promise<RunRecord> {
  const harness = HARNESS;
  const opts = { ...o, id: o.id ?? randomUUID().replaceAll("-", "") };
  const evalMode: EvalMode = opts.evalMode ?? "aided";
  const privacyAwarePrompt = Boolean(opts.privacyAwarePrompt);

  return inSpan(
    "crmarena_eval",
    traceAttrs({
      name: "crmarena_pro_task",
      sessionId:
        opts.tag === "ui"
          ? `session:${opts.parent ? opts.parent.thread || opts.parent.run_id : opts.id}`
          : opts.tag
            ? `batch:${opts.tag}`
            : undefined,
      tags: [
        "crmarena-pro",
        `harness:${harness}`,
        task.split,
        task.task,
        model.id,
        evalMode,
        privacyAwarePrompt ? "privacy_aware" : "",
        opts.extensions ? "extensions" : "",
        opts.tag ?? "",
      ],
      input: freeInstruction(task, opts.instruction) || task.query,
      metadata: {
        id: task.id,
        idx: task.idx,
        split: task.split,
        org_type: task.org_type,
        interactive: task.interactive,
        task: task.task,
        reward_metric: task.reward_metric,
        eval_mode: evalMode,
        privacy_aware_prompt: privacyAwarePrompt,
        harness,
        extensions: Boolean(opts.extensions),
      },
    }),
    async (span) => {
      const rec = await runTaskInner(deps, task, model, opts);
      span.setAttributes(
        attrs({
          "langfuse.trace.output": rec.answer || rec.error,
          "langfuse.trace.metadata.run_id": rec.run_id,
          "crmarena.score": rec.score,
          "langfuse.observation.type": "agent",
          "langfuse.trace.metadata.prompt_chars": rec.prompt?.length,
          "langfuse.trace.metadata.steps": rec.steps,
          "langfuse.trace.metadata.tools": rec.tool_calls,
          "langfuse.trace.metadata.queries": rec.query_calls,
          "langfuse.trace.metadata.query_errors": rec.query_errors,
        }),
      );
      if (rec.error) fail(span, rec.error);
      if (rec.score != null) postRewardScore(currentTraceId(), rec.score, task.reward_metric);
      return rec;
    },
  );
}

async function runTaskInner(deps: RunDeps, task: CrmTask, model: ModelOption, opts: RunOpts): Promise<RunRecord> {
  const runId = opts.id ?? randomUUID().replaceAll("-", "");
  const parent = opts.parent;
  const free = parent ? (opts.instruction?.trim() ?? "") : freeInstruction(task, opts.instruction);
  const evalMode: EvalMode = opts.evalMode ?? "aided";
  const privacyAwarePrompt = Boolean(opts.privacyAwarePrompt);
  const notify: Emit = (ev) => opts.emit?.(ev);

  const usage: Usage[] = [];
  const calls: ToolCall[] = [];
  const transcript: TranscriptItem[] = [];
  let prompt = "";
  let answer = "";
  let parsedAnswer: string[] | null = null;
  let reward: number | FuzzyReward | null = null;
  let agentInfo: Record<string, unknown> | null = null;
  let steps = 0;
  let error = "";
  let score: number | null = null;
  let completed = false;
  const t0 = Date.now();

  try {
    notify({ type: "status", stage: "ready", org_type: task.org_type, ms: 0 });
    const exec = deps.exec ?? runAgent;
    // Web runs form a thread (root run + follow-ups) that the checkpointer continues; batch runs need none.
    const thread = opts.tag === "ui" ? (parent ? parent.thread || parent.run_id : runId) : undefined;
    const r = await exec(
      task,
      model,
      deps.config.crmDir,
      deps.config.timeoutMs,
      {
        evalMode,
        privacyAwarePrompt,
        instruction: free,
        thread,
        extensions: Boolean(opts.extensions),
      },
      notify,
    );
    steps = r.usage.length;
    usage.push(...r.usage);
    prompt = r.prompt;
    answer = r.answer;
    parsedAnswer = r.parsed_answer ?? null;
    reward = free ? null : r.reward;
    agentInfo = r.agent_info ?? null;
    error = r.error;
    completed = !error && Boolean(answer);
    calls.push(...r.calls);

    for (const m of r.traj ?? []) if (m.role !== "system") transcript.push({ role: m.role, text: m.content });
    if (!free) {
      score = completed ? scoreOfReward(r.reward) : 0;
      notify({ type: "reward", reward: r.reward, score, parsed_answer: parsedAnswer });
    }
  } catch (e) {
    error = error || errText(e);
    if (!free) score = 0;
    notify({ type: "error", message: error });
  }

  const tokens = sumTokens(usage);
  const record: RunRecord = {
    run_id: runId,
    trace_id: currentTraceId(),
    task_id: task.id,
    idx: task.idx,
    split: task.split,
    org_type: task.org_type,
    interactive: task.interactive,
    task: task.task,
    skill: task.skill,
    agent_type: task.agent_type,
    reward_metric: task.reward_metric,
    eval_mode: evalMode,
    privacy_aware_prompt: privacyAwarePrompt,
    harness: HARNESS,
    extensions: Boolean(opts.extensions),
    model: model.id,
    tag: opts.tag ?? "",
    created_at: new Date().toISOString().slice(0, 19),
    ms: Date.now() - t0,
    steps,
    query_calls: calls.filter(c => c.tool === "SOQL" || c.tool === "SOSL").length,
    query_errors: calls.filter(c => !c.ok && (c.tool === "SOQL" || c.tool === "SOSL")).length,
    tool_calls: calls.length,
    tool_errors: calls.filter((c) => !c.ok).length,
    completed,
    score,
    reward,
    gt_answer: task.answer,
    parsed_answer: parsedAnswer,
    tokens,
    cost: cost(model, usage),
    error,
    free: Boolean(free),
    thread: free ? (parent ? parent.thread || parent.run_id : runId) : null,
    parent: parent?.run_id ?? null,
    query: free || task.query,
    answer,
    ...(agentInfo ? { agent_info: agentInfo } : {}),
    calls,
    usage,
    traj: transcript,
    ...(prompt ? { prompt } : {}),
  };

  if (deps.store) {
    await deps.store.save(record).catch((e) => console.error(`[run] ${runId} save failed:`, e));
  }
  notify({
    type: "result",
    record: {
      run_id: record.run_id,
      task_id: record.task_id,
      idx: record.idx,
      split: record.split,
      org_type: record.org_type,
      interactive: record.interactive,
      task: record.task,
      skill: record.skill,
      reward_metric: record.reward_metric,
      eval_mode: record.eval_mode,
      privacy_aware_prompt: record.privacy_aware_prompt,
      harness: record.harness,
      extensions: record.extensions,
      model: record.model,
      score: record.score,
      reward: record.reward,
      completed: record.completed,
      tool_calls: record.tool_calls,
      tool_errors: record.tool_errors,
      steps: record.steps,
      ms: record.ms,
      tokens: record.tokens,
      cost: record.cost,
      error: record.error,
      tag: record.tag,
      created_at: record.created_at,
      free: record.free,
      query: record.query,
      thread: record.thread,
      parent: record.parent,
      answer: record.answer,
    },
  });
  return record;
}
