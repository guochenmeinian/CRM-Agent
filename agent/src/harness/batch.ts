/**
 * 一批评测：从 AppWorld 题库选题 → 逐题跑（runTask）→ 汇总 → 存成一份批次报告（batches 表，一个 tag 一份）。
 * 命令行（cli/eval.ts）和网页上的“新评测”（POST /api/v1/batches）共用。
 *
 * 跑的过程中每做完一道题就把报告存一次（status = running，带 total），网页上的卡片据此显示进度；
 * 跑完 status = done。进程中途没了，报告停在 running，updated_at 不再动，读的时候超过 STALE_MS 就当作中断。
 *
 * 指标沿用 AppWorld 论文：
 *   TGC（task goal completion）      通过的题 / 总题数；一道题要它的单元测试全过才算通过
 *   SGC（scenario goal completion）  一个场景的 3 个变体全通过才算；比 TGC 更看稳定性
 */
import type { Config } from "../config.js";
import { DEFAULT_AGENT, type AgentName } from "./agents/index.js";
import { label, type ModelOption } from "../models.js";
import type { EnvPool } from "../sandbox/appworld/pool.js";
import { pickSet, SETS, type SetName } from "../sandbox/appworld/sets.js";
import { sampleTasks, scenarioOf, type AppWorldTask, type AppWorldTasks, type Split } from "../sandbox/appworld/tasks.js";
import { summary, type RunRecord, type RunStore } from "../store/runs.js";
import type { Db } from "../store/db.js";
import type { TurnRunner } from "./loop.js";
import { runTask } from "./run.js";

export const STALE_MS = 30 * 60_000;

export interface BatchOpts {
  model: ModelOption;
  split: Split;
  sample: number;          // 按场景哈希抽 N 道，同样的 N 每次是同一批，同一场景的变体一起抽
  limit: number;
  concurrency: number;
  tag?: string;
  resume?: boolean;        // 同一个 tag 下已经跑完（没出错）的题跳过
  agent?: AgentName;       // 执行 agent 的变体，默认 react；official = 官方 ReAct 基线
  set?: SetName;           // 自我改进实验的固定题集（sets.ts）；给了就忽略 split / sample
}

export interface BatchDeps {
  config: Config;
  bank: AppWorldTasks;
  pool: EnvPool;
  runner: TurnRunner;
  store: RunStore;
  db: Db;
}

type Row = ReturnType<typeof summary>;

export function batchTag(o: BatchOpts): string {
  return o.tag || [label(o.model), o.agent && o.agent !== DEFAULT_AGENT ? o.agent.replace("+", "-") : "", o.set ?? o.split, !o.set && o.sample ? `s${o.sample}` : ""].filter(Boolean).join("_");
}

export function batchTasks(bank: AppWorldTasks, o: BatchOpts): AppWorldTask[] {
  let tasks = o.set ? pickSet(bank, o.set) : bank.list(o.split);
  if (o.sample && !o.set) tasks = sampleTasks(tasks, o.sample);
  if (o.limit) tasks = tasks.slice(0, o.limit);
  return tasks;
}

export function aggregate(rows: Row[]) {
  const n = rows.length;
  if (!n) return { n: 0 } as const;
  const sum = (f: (r: Row) => number) => rows.reduce((a, r) => a + f(r), 0);
  const calls = sum((r) => r.tool_calls);
  const costs = rows.map((r) => r.cost).filter((c): c is number => typeof c === "number");
  const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
  const scenarios = new Map<string, boolean>();
  for (const r of rows) {
    const s = r.scenario ?? scenarioOf(r.task_id);
    scenarios.set(s, (scenarios.get(s) ?? true) && !!r.passed);
  }
  return {
    n,
    tgc: round(sum((r) => (r.passed ? 1 : 0)) / n, 4),
    sgc: round([...scenarios.values()].filter(Boolean).length / scenarios.size, 4),
    scenarios: scenarios.size,
    check_rate: round(sum((r) => r.checks_passed) / Math.max(1, sum((r) => r.checks_total)), 4),
    // 交了卷的比例：没交卷 = 步数或时间用完、或者模型自己停了
    completed_rate: round(sum((r) => (r.completed ? 1 : 0)) / n, 4),
    avg_steps: round(sum((r) => r.steps) / n, 2),
    exec_error_rate: round(sum((r) => r.tool_errors) / Math.max(1, calls), 4),
    run_errors: rows.filter((r) => r.error).length,
    avg_seconds: round(sum((r) => r.ms) / n / 1000, 1),
    tokens: Object.fromEntries(["prompt", "cache_read", "output"].map((k) => [k, sum((r) => r.tokens?.[k] ?? 0)])),
    cost: costs.length ? round(costs.reduce((a, c) => a + c, 0), 4) : null,
  };
}

/** 总体 + 按难度（1–3，只有 train / dev 有） */
export function summarize(rows: Row[]) {
  const byDifficulty = new Map<string, Row[]>();
  for (const r of rows) if (r.difficulty != null) byDifficulty.set(String(r.difficulty), [...(byDifficulty.get(String(r.difficulty)) ?? []), r]);
  return { overall: aggregate(rows), by_difficulty: Object.fromEntries([...byDifficulty].sort().map(([d, rs]) => [d, aggregate(rs)])) };
}

/** 简单的并发池 */
async function pool<T>(items: T[], size: number, work: (t: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    for (let t = queue.shift(); t !== undefined; t = queue.shift()) await work(t);
  }));
}

/** 跑一批。onTask 每做完一道题调一次（命令行打印进度用）。返回汇总。并发默认等于环境服务的个数。 */
export async function runBatch(deps: BatchDeps, o: BatchOpts, tasks = batchTasks(deps.bank, o),
  onTask?: (rec: RunRecord, done: number, todo: number) => void) {
  const tag = batchTag(o);
  const done = new Map(o.resume ? [...await deps.store.latestByTask(tag)].filter(([, r]) => !r.error) : []);
  const todo = tasks.filter((t) => !done.has(t.task_id));
  const wanted = new Set(tasks.map((t) => t.task_id));
  const latest = new Map<string, Row>([...done].filter(([id]) => wanted.has(id)).map(([id, r]) => [id, summary(r)] as const));
  const t0 = Date.now();
  const createdAt = new Date().toISOString().slice(0, 19);

  // 存一次报告：配置 + 进度 + 到目前为止的结果
  let saving = Promise.resolve();
  const save = (status: "running" | "done") => {
    const rows = [...latest.values()].sort((x, y) => x.task_id.localeCompare(y.task_id));
    const report = { tag, model: o.model.id, agent: o.agent ?? DEFAULT_AGENT, split: o.set ? SETS[o.set].split : o.split, set: o.set ?? null, sample: o.set ? null : o.sample || null, status, total: tasks.length,
      updated_at: new Date().toISOString(), wall_seconds: Math.round((Date.now() - t0) / 100) / 10, created_at: createdAt,
      summary: summarize(rows), tasks: rows };
    saving = saving.then(() => deps.db.saveBatch(tag, report)).catch((e) => console.error(`[batch] ${tag} 报告保存失败:`, e));
    return saving;
  };

  await save("running");
  let n = 0;
  await pool(todo, o.concurrency || deps.pool.size || 1, async (t) => {
    const rec = await runTask({ config: deps.config, pool: deps.pool, runner: deps.runner, store: deps.store }, t, o.model, { tag, agent: o.agent });
    latest.set(t.task_id, summary(rec));
    n++;
    onTask?.(rec, n, todo.length);
    await save("running");
  });
  await save("done");
  const rows = [...latest.values()];
  return { tag, total: tasks.length, todo: todo.length, summary: summarize(rows) };
}
