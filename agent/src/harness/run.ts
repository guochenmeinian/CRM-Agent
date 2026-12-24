/** Runs one benchmark task or one free-chat turn, then builds, saves and emits its record. */
import { randomUUID } from "node:crypto";
import type { Config } from "../config.js";
import { cost, type ModelOption, type Usage } from "../models.js";
import { attrs, currentTraceId, fail, inSpan, postRewardScore, traceAttrs } from "../obs/trace.js";
import type { CrmTask, EvalMode } from "../sandbox/crm/tasks.js";
import type { Emit, ToolCall } from "../sandbox/types.js";
import { summary, type RunRecord, type RunStore } from "../store/runs.js";
import { runAgent } from "./runners.js";
import { PI, type FuzzyReward, type Harness, type HarnessRunner } from "./types.js";

export interface TranscriptItem {
  role: string;
  text: string;
}

export const STOPPED = "Stopped";

export interface RunOpts {
  /** Chosen by the caller when it has to address the run while it is active. */
  id?: string;
  signal?: AbortSignal;
  harness?: Harness;
  emit?: Emit;
  tag?: string;
  evalMode?: EvalMode;
  privacyAwarePrompt?: boolean;
  instruction?: string;
  parent?: RunRecord;
}

type ResolvedOpts = RunOpts & Required<Pick<RunOpts, "harness" | "tag" | "evalMode" | "privacyAwarePrompt">> & { id: string; thread: string };

const freeInstruction = (task: CrmTask, instruction?: string) =>
  instruction?.trim() && instruction.trim() !== task.query.trim() ? instruction.trim() : "";

const sumTokens = (usage: Usage[]) => ({
  prompt: usage.reduce((a, u) => a + u.prompt, 0),
  cache_read: usage.reduce((a, u) => a + u.cache_read, 0),
  output: usage.reduce((a, u) => a + u.output, 0),
});

/** Calls that read Salesforce. */
const isQuery = (c: ToolCall) => ["SOQL", "SOSL", "query_crm_soql", "search_crm_sosl", "issue_soql_query", "issue_sosl_query"].includes(c.tool);

export interface RunDeps {
  config: Config;
  store?: RunStore;
  requireSave?: boolean;
  exec?: HarnessRunner;
}

const scoreOf = (reward: number | FuzzyReward) => (typeof reward === "number" ? reward : reward.f1);

export function runTask(deps: RunDeps, task: CrmTask, model: ModelOption, o: RunOpts = {}): Promise<RunRecord> {
  const id = o.id ?? randomUUID().replaceAll("-", "");
  const opts = {
    ...o,
    id,
    harness: o.harness ?? PI,
    tag: o.tag ?? "",
    evalMode: o.evalMode ?? "aided",
    privacyAwarePrompt: Boolean(o.privacyAwarePrompt),
    /** A web run and its follow-ups share the id of the first run. */
    thread: o.parent ? o.parent.thread || o.parent.run_id : id,
  };
  const { harness, evalMode, privacyAwarePrompt } = opts;

  return inSpan(
    "crmarena_eval",
    traceAttrs({
      name: "crmarena_pro_task",
      sessionId: opts.tag === "ui" ? `session:${opts.thread}` : opts.tag ? `batch:${opts.tag}` : undefined,
      tags: [
        "crmarena-pro",
        `harness:${harness}`,
        task.split,
        task.task,
        model.id,
        evalMode,
        privacyAwarePrompt ? "privacy_aware" : "",
        opts.tag,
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

/** What a run emitted so far. A run that ends early is saved with these steps. */
class Progress {
  private text = new Map<number, string>();
  private done: ToolCall[] = [];

  add(ev: Record<string, any>) {
    if (ev.type === "step_start") this.text.set(ev.step, "");
    else if (ev.type === "text") this.text.set(ev.step, (this.text.get(ev.step) ?? "") + ev.delta);
    else if (ev.type === "tool_end") {
      const { type: _, preview, ...call } = ev;
      this.done.push({ ...call, result: preview } as ToolCall);
    }
  }

  get steps() {
    return this.text.size;
  }

  calls() {
    return [...this.done].sort((a, b) => a.seq - b.seq);
  }

  transcript(query: string): TranscriptItem[] {
    if (!this.text.size) return [];
    return [
      { role: "user", text: query },
      ...[...this.text].flatMap(([step, text]) => [
        { role: "assistant", text },
        ...this.calls().filter((c) => c.turn === step).map((c) => ({ role: "tool", text: c.result })),
      ]),
    ];
  }
}

async function runTaskInner(deps: RunDeps, task: CrmTask, model: ModelOption, opts: ResolvedOpts): Promise<RunRecord> {
  const { id: runId, parent, evalMode, privacyAwarePrompt, harness, tag } = opts;
  const free = parent ? (opts.instruction?.trim() ?? "") : freeInstruction(task, opts.instruction);
  const progress = new Progress();
  const notify: Emit = (ev) => {
    progress.add(ev);
    opts.emit?.(ev);
  };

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
    notify({ type: "status", stage: "ready", run_id: runId, org_type: task.org_type, ms: 0 });
    const exec = deps.exec ?? runAgent;
    const r = await exec(
      task,
      model,
      deps.config.crmDir,
      deps.config.timeoutMs,
      {
        evalMode,
        privacyAwarePrompt,
        harness,
        instruction: free,
        // Only web runs are continued from a checkpoint.
        thread: tag === "ui" ? opts.thread : undefined,
        stream: Boolean(opts.emit),
        signal: opts.signal,
      },
      notify,
    );
    steps = Array.isArray(r.agent_info.contextSteps) ? r.agent_info.contextSteps.length : r.usage.length;
    usage.push(...r.usage);
    prompt = r.prompt;
    answer = r.answer;
    parsedAnswer = r.parsed_answer ?? null;
    reward = free ? null : r.reward;
    agentInfo = r.agent_info ?? null;
    error = r.error;
    completed = !error && Boolean(answer);
    calls.push(...r.calls);

    for (const m of r.traj ?? []) if (m.role !== "system") {
      const requested = m.tool_calls?.map((c) => `<tool>${c.function.name}(${c.function.arguments})</tool>`).join("\n");
      transcript.push({ role: m.role, text: [m.content, requested].filter(Boolean).join("\n") });
    }
    if (!free) {
      score = completed ? scoreOf(r.reward) : 0;
      notify({ type: "reward", reward: r.reward, score, parsed_answer: parsedAnswer });
    }
  } catch (e) {
    const stopped = Boolean(opts.signal?.aborted);
    error = stopped ? STOPPED : e instanceof Error ? e.message : String(e);
    // A run the user stopped says nothing about the agent, so it has no score.
    if (!free && !stopped) score = 0;
    calls.push(...progress.calls());
    transcript.push(...progress.transcript(free || task.query));
    steps = progress.steps;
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
    harness,
    model: model.id,
    tag,
    created_at: new Date().toISOString().slice(0, 19),
    ms: Date.now() - t0,
    steps,
    query_calls: calls.filter(isQuery).length,
    query_errors: calls.filter((c) => !c.ok && isQuery(c)).length,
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
    thread: free ? opts.thread : null,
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
    await deps.store.save(record).catch((e) => {
      if (deps.requireSave) throw e;
      console.error(`[run] ${runId} save failed:`, e);
    });
  }
  notify({ type: "result", record: { ...summary(record), answer } });
  return record;
}
