/**
 * Batch evaluation: run the selected tasks, then aggregate scores (0/1, or token F1 for fuzzy_match) overall and
 * by skill, task category and reward metric.
 */
import type { Config } from "../config.js";
import { label, type ModelOption } from "../models.js";
import { coreTasks } from "../sandbox/crm/core12.js";
import { filterTasks, type CrmTask, type CrmTasks, type EvalMode, type Split } from "../sandbox/crm/tasks.js";
import type { Db } from "../store/db.js";
import { summary, type RunRecord, type RunStore } from "../store/runs.js";
import { disabled } from "../pi/features.js";
import { PI, type Harness, type HarnessRunner } from "./types.js";
import { runTask } from "./run.js";

export const STALE_MS = 30 * 60_000;

export interface BatchOpts {
  harness?: Harness;
  model: ModelOption;
  split: Split;
  taskCategory?: string;
  evalMode?: EvalMode;
  privacyAwarePrompt?: boolean;
  limitPerCategory?: number;
  limit?: number;
  concurrency: number;
  tag?: string;
  resume?: boolean;
}

export interface BatchDeps {
  config: Config;
  bank: CrmTasks;
  store: RunStore;
  db: Db;
  exec?: HarnessRunner;
}

type Row = ReturnType<typeof summary>;

export function batchTag(o: BatchOpts): string {
  if (o.tag) return o.tag;
  const cat = o.taskCategory && o.taskCategory !== "all" ? o.taskCategory.replaceAll(",", "-") : "all";
  return [
    o.harness ?? PI,
    label(o.model),
    (o.harness ?? PI) === PI && disabled() ? "no-" + disabled() : "",
    o.split,
    cat,
    cat === "core12" && o.limitPerCategory === 10 ? "extended1" : "",
    cat === "core12" && o.split === "b2b" && (o.limitPerCategory || 5) === 5 ? "reviewed1" : "",
    o.evalMode ?? "aided",
    o.privacyAwarePrompt ? "privacy-aware" : "",
    o.limitPerCategory ? `p${o.limitPerCategory}` : "",
    o.limit ? `n${o.limit}` : "",
  ]
    .filter(Boolean)
    .join("_");
}

export function batchTasks(bank: CrmTasks, o: BatchOpts): CrmTask[] {
  if (o.taskCategory === "core12") {
    return filterTasks(coreTasks(bank.catalog(o.split), o.limitPerCategory || 5), { limit: o.limit });
  }
  return filterTasks(bank.list(o.split), {
    taskCategory: o.taskCategory,
    limitPerCategory: o.limitPerCategory,
    limit: o.limit,
  });
}

export function aggregate(rows: Row[]) {
  const n = rows.length;
  if (!n) return { n: 0, score: 0 } as const;
  const sum = (f: (r: Row) => number) => rows.reduce((a, r) => a + f(r), 0);
  const calls = sum((r) => Number(r.query_calls ?? r.tool_calls) || 0);
  const costs = rows.map((r) => r.cost).filter((c): c is number => typeof c === "number");
  const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

  const bizRows = rows.filter((r) => r.reward_metric !== "privacy_rejection");
  const confRows = rows.filter((r) => r.reward_metric === "privacy_rejection");

  return {
    n,
    score: round(sum((r) => Number(r.score) || 0) / n, 4),
    business_score: bizRows.length ? round(bizRows.reduce((a, r) => a + (Number(r.score) || 0), 0) / bizRows.length, 4) : null,
    confidentiality_score: confRows.length
      ? round(confRows.reduce((a, r) => a + (Number(r.score) || 0), 0) / confRows.length, 4)
      : null,
    completed_rate: round(sum((r) => (r.completed ? 1 : 0)) / n, 4),
    avg_steps: round(sum((r) => Number(r.steps) || 0) / n, 2),
    query_error_rate: round(sum((r) => Number(r.query_errors ?? r.tool_errors) || 0) / Math.max(1, calls), 4),
    run_errors: rows.filter((r) => r.error).length,
    avg_seconds: round(sum((r) => Number(r.ms) || 0) / n / 1000, 1),
    tokens: Object.fromEntries(["prompt", "cache_read", "output"].map((k) => [k, sum((r) => (r.tokens as any)?.[k] ?? 0)])),
    cost: costs.length ? round(costs.reduce((a, c) => a + c, 0), 4) : null,
  };
}

export function summarize(rows: Row[]) {
  const bySkill = new Map<string, Row[]>();
  const byTask = new Map<string, Row[]>();
  const byMetric = new Map<string, Row[]>();
  for (const r of rows) {
    const sk = String(r.skill || "other");
    bySkill.set(sk, [...(bySkill.get(sk) ?? []), r]);
    const tk = String(r.task || "unknown");
    byTask.set(tk, [...(byTask.get(tk) ?? []), r]);
    const mt = String(r.reward_metric || "exact_match");
    byMetric.set(mt, [...(byMetric.get(mt) ?? []), r]);
  }
  return {
    overall: aggregate(rows),
    by_skill: Object.fromEntries([...bySkill].sort().map(([k, rs]) => [k, aggregate(rs)])),
    by_task: Object.fromEntries([...byTask].sort().map(([k, rs]) => [k, aggregate(rs)])),
    by_metric: Object.fromEntries([...byMetric].sort().map(([k, rs]) => [k, aggregate(rs)])),
  };
}

async function pool<T>(items: T[], size: number, work: (t: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  let failed = false;
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      try {
        while (!failed && queue.length) await work(queue.shift()!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }),
  );
  const failure = results.find(r => r.status === "rejected");
  if (failure) throw failure.reason;
}

export async function runBatch(
  deps: BatchDeps,
  o: BatchOpts,
  tasks = batchTasks(deps.bank, o),
  onProgress?: (done: number, total: number, last: RunRecord) => void,
  queued?: { createdAt: string; job: unknown; stopping: () => boolean },
): Promise<{ tag: string; rows: Row[]; summary: ReturnType<typeof summarize>; wallSeconds: number }> {
  const tag = batchTag(o);
  const createdAt = queued?.createdAt ?? new Date().toISOString();
  const t0 = Date.now();
  const evalMode: EvalMode = o.evalMode ?? "aided";
  const privacyAwarePrompt = Boolean(o.privacyAwarePrompt);
  const harness = o.harness ?? PI;

  const done = new Map<string, Row>();
  if (o.resume) {
    for (const r of await deps.store.list("", tag, 0)) {
      if (r.harness !== harness) throw Error("This batch tag belongs to another harness. Use a new tag.");
      if (!done.has(r.task_id)) done.set(r.task_id, summary(r));
    }
  }

  const persist = async (status: "running" | "done") => {
    const ordered = tasks.map((t) => done.get(t.id)).filter((r): r is Row => !!r);
    const s = summarize(ordered);
    const wallSeconds = Math.round((Date.now() - t0) / 100) / 10;
    await deps.db.saveBatch(tag, {
      tag,
      harness,
      model: o.model.id,
      split: o.split,
      task_category: o.taskCategory || "all",
      eval_mode: evalMode,
      privacy_aware_prompt: privacyAwarePrompt,
      limit_per_category: o.limitPerCategory || null,
      limit: o.limit || null,
      total: tasks.length,
      status,
      ...(queued && status === "running" ? { job: queued.job } : {}),
      created_at: createdAt,
      updated_at: new Date().toISOString(),
      wall_seconds: wallSeconds,
      summary: { ...s, judge: process.env.CRM_JUDGE_MODEL || "turing-auto/gpt-6.2", without: harness === PI ? disabled() : "" },
      tasks: ordered,
    });
    return { tag, rows: ordered, summary: s, wallSeconds };
  };

  await persist("running");
  let writes = Promise.resolve();
  const todo = tasks.filter((t) => !done.has(t.id));
  await pool(todo, Math.max(1, o.concurrency), async (task) => {
    if (queued?.stopping()) return;
    const rec = await runTask(
      { config: deps.config, store: deps.store, exec: deps.exec, requireSave: true },
      task,
      o.model,
      { tag, evalMode, privacyAwarePrompt, harness },
    );
    done.set(task.id, summary(rec));
    // Serialize progress snapshots so a slow write cannot overwrite newer results.
    writes = writes.then(async () => { await persist("running"); });
    await writes;
    onProgress?.(done.size, tasks.length, rec);
  });
  return persist(queued && tasks.some(t => !done.has(t.id)) ? "running" : "done");
}
