/**
 * HTTP API（给 web 用；成功是 {code: 0, message: "ok", data}，失败是 {detail}）。
 *
 *   GET  /health
 *   GET  /api/v1/models                     可选模型
 *   GET  /api/v1/obs                        Langfuse 会话页前缀
 *   GET  /api/v1/env/status                 每个 AppWorld 环境服务是否在线
 *   GET  /api/v1/tasks?split=&q=            题目列表（带最近一次运行结果）
 *   GET  /api/v1/tasks/:task_id             一道题：题面、主管、时间、难度、涉及的应用
 *   GET  /api/v1/batches                    评测批次（每个 tag 一份报告，含逐题结果和进度）+ 题库概况
 *   POST /api/v1/batches                    {model?, split?, sample?} 在后台开一批评测（和 npm run eval 同一套），返回 tag
 *   GET  /api/v1/tasks/:id/seed             这道题在底库上放的场景数据（按表）
 *   POST /api/v1/runs/stream                {task_id, model?, tag?, instruction?} → SSE（instruction 和原题不同 = 自由提问，不判分）：status / step_* / tool_* / verify / result
 *   GET  /api/v1/runs?task_id=&tag=         运行记录摘要
 *   GET  /api/v1/runs/:run_id               一次运行的完整轨迹
 */
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Config } from "../config.js";
import { langfuseProject } from "../obs/trace.js";
import type { TurnRunner } from "../harness/loop.js";
import { runTask } from "../harness/run.js";
import { batchTag, runBatch, STALE_MS } from "../harness/batch.js";
import { catalog, publicModel, resolveModel, type ModelOption } from "../models.js";
import type { EnvPool } from "../sandbox/appworld/pool.js";
import { isSplit, SPLITS, type AppWorldTask, type AppWorldTasks } from "../sandbox/appworld/tasks.js";
import type { RunStore } from "../store/runs.js";
import type { KV } from "../store/kv.js";
import type { Db } from "../store/db.js";

export interface AppDeps {
  config: Config;
  bank: AppWorldTasks;
  pool: EnvPool;
  runs: RunStore;
  runner: TurnRunner;
  db: Db;
  kv: KV;
}

const ok = (data: unknown) => ({ code: 0, message: "ok", data });

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type Event = Record<string, unknown>;

/**
 * 评测批次：batches 表，一个 tag 一份报告（同 tag 重跑会覆盖），新的在前。
 * 每份带配置（模型、划分、抽样）、汇总指标，以及逐题结果（前端拿来做两批对比、点开看那次运行）。
 */
async function batches(db: Db) {
  const out = [];
  for (const r of await db.listBatches()) {
    if (!isSplit(r.split)) continue;   // 只认带划分的批次
    const rows: Array<Record<string, any>> = r.tasks ?? [];
    const n = rows.length || 1;
    const avg = (k: string) => Math.round((rows.reduce((a, x) => a + (Number(x[k]) || 0), 0) / n) * 10) / 10;
    const all = r.summary?.overall ?? {};
    out.push({
      tag: r.tag, model: r.model, split: r.split, sample: r.sample ?? null, created_at: r.created_at, n: rows.length,
      tgc: all.tgc ?? 0, sgc: all.sgc ?? 0, check_rate: all.check_rate ?? 0, completed_rate: all.completed_rate ?? 0,
      by_difficulty: Object.fromEntries(Object.entries(r.summary?.by_difficulty ?? {}).map(([d, b]: [string, any]) => [d, { n: b.n, tgc: b.tgc }])),
      avg_steps: avg("steps"), avg_seconds: Math.round(avg("ms") / 100) / 10,
      avg_prompt: Math.round(rows.reduce((a, x) => a + (x.tokens?.prompt ?? 0), 0) / n),
      cost: all.cost ?? null, run_errors: all.run_errors ?? 0, wall_seconds: r.wall_seconds ?? null,
      // running：还在跑（total 是总题数，n 是已经跑完的）；stopped：报告停在 running 但很久没更新（进程没了）
      status: r.status !== "running" ? "done" : Date.now() - Date.parse(r.updated_at ?? r.created_at) > STALE_MS ? "stopped" : "running",
      total: r.total ?? rows.length,
      tasks: Object.fromEntries(rows.map((x) => [x.task_id, { passed: !!x.passed, run_id: x.run_id, error: !!x.error,
        checks: `${x.checks_passed ?? 0}/${x.checks_total ?? 0}`, steps: x.steps ?? 0, completed: !!x.completed }])),
    });
  }
  return out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

/** 开一个 SSE 响应，返回写事件和结束的函数。客户端断开只是不再写，后台那道题照样跑完并保存。 */
function sse(reply: FastifyReply) {
  reply.hijack();
  reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
  const alive = () => !reply.raw.writableEnded && !reply.raw.destroyed;
  return {
    send: (ev: Event) => { if (alive()) reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`); },
    end: () => { if (alive()) { reply.raw.write("data: [DONE]\n\n"); reply.raw.end(); } },
  };
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { config, bank, pool, runs, db, kv } = deps;
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 });
  const API = "/api/v1";

  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && config.corsOrigins.includes(origin)) {
      reply.header("Access-Control-Allow-Origin", origin).header("Access-Control-Allow-Headers", "*")
        .header("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    }
  });
  app.setErrorHandler((e, _req, reply) => {
    const err = e instanceof Error ? e : new Error(String(e));
    const status = err instanceof HttpError ? err.status : (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) console.error("[api]", err);
    reply.code(status).send({ detail: err.message });
  });

  const model = (id?: string | null): ModelOption => {
    const m = resolveModel(config, id ?? "");
    if (!m) throw new HttpError(id ? 400 : 503, id ? `未知模型 ${id}` : "未配置模型");
    return m;
  };
  const taskOr404 = (id: string): AppWorldTask => {
    const t = bank.get(id);
    if (!t) throw new HttpError(404, "task not found");
    return t;
  };

  app.get("/health", async () => {
    let redis = config.redisUrl ? "up" : "memory", postgres = "up";
    try { await kv.exists("oa:health"); } catch { redis = "down"; }
    try { await db.listBatches(); } catch { postgres = "down"; }
    return { status: "ok", llm: catalog(config).length > 0, tasks: bank.load().size, envs: pool.size, postgres, redis };
  });

  app.get(`${API}/models`, async () => {
    const def = resolveModel(config);
    return ok(catalog(config).map((m) => publicModel(m, m.id === def?.id)));
  });

  /** Langfuse 会话页的前缀：网页拼上会话 id 就是这个会话的追踪。没开追踪返回 null */
  app.get(`${API}/obs`, async () => {
    const pid = config.langfuse && config.langfuseUi ? await langfuseProject() : null;
    return ok({ sessions: pid ? `${config.langfuseUi.replace(/\/$/, "")}/project/${pid}/sessions/` : null });
  });

  app.get(`${API}/env/status`, async () => ok(await pool.status()));

  // ---------------------------------------------------------------- 题目
  app.get<{ Querystring: { split?: string; q?: string } }>(`${API}/tasks`, async (req) => {
    const { split = "", q = "" } = req.query;
    if (split && !isSplit(split)) throw new HttpError(400, `split 只能是 ${SPLITS.join(" / ")}`);
    const last = await runs.latestByTask();
    const rows = bank.list(split && isSplit(split) ? split : undefined)
      .filter((t) => !q || t.instruction.toLowerCase().includes(q.toLowerCase()))
      .map((t) => {
        const lr = last.get(t.task_id);
        return {
          task_id: t.task_id, split: t.split, instruction: t.instruction, difficulty: t.difficulty ?? null, apps: t.apps ?? [],
          last_run: lr ? { run_id: lr.run_id, passed: lr.passed, checks_passed: lr.checks_passed, checks_total: lr.checks_total, model: lr.model } : null,
        };
      });
    return ok({ splits: SPLITS, tasks: rows });
  });

  app.get<{ Params: { id: string } }>(`${API}/tasks/:id`, async (req) => {
    const t = taskOr404(req.params.id);
    const answer = bank.answer(t.task_id);
    return ok({ ...t, ...(answer !== undefined ? { expected_answer: answer } : {}), expected_first: bank.expectedFirst(t.task_id) });
  });

  app.get<{ Params: { id: string } }>(`${API}/tasks/:id/seed`, async (req) => ok(bank.seed(taskOr404(req.params.id).task_id)));

  // ---------------------------------------------------------------- 评测
  app.get(`${API}/batches`, async () => {
    const counts = Object.fromEntries(SPLITS.map((s) => [s, bank.ids(s).length]));
    return ok({ splits: counts, envs: pool.size, batches: await batches(db) });
  });

  // 网页上开一批评测：后台跑，进度看 GET /batches
  const live = new Set<string>();
  app.post<{ Body: { model?: string; split?: string; sample?: number } }>(`${API}/batches`, async (req) => {
    const b = req.body ?? {};
    const split = b.split ?? "dev";
    if (!isSplit(split)) throw new HttpError(400, `split 只能是 ${SPLITS.join(" / ")}`);
    const opts = { model: model(b.model), split, sample: Math.max(0, Number(b.sample) || 0), limit: 0, concurrency: pool.size };
    // 网页开的批次 tag 带上时间，不覆盖之前同样配置的那批
    const tag = `${batchTag(opts)}_${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`;
    if (live.has(tag)) throw new HttpError(409, "这批已经在跑了");
    live.add(tag);
    void runBatch({ config, bank, pool, runner: deps.runner, store: runs, db }, { ...opts, tag })
      .catch((e) => console.error(`[batch] ${tag} failed:`, e)).finally(() => live.delete(tag));
    return ok({ tag });
  });

  app.post<{ Body: { task_id?: string; model?: string; tag?: string; instruction?: string } }>(`${API}/runs/stream`, async (req, reply) => {
    const t = taskOr404(req.body?.task_id ?? "");
    const m = model(req.body?.model);
    const out = sse(reply);
    void runTask({ config, pool, runner: deps.runner, store: runs }, t, m, { emit: out.send, tag: req.body?.tag ?? "ui", instruction: req.body?.instruction, changes: true }).finally(out.end);
  });

  app.get<{ Querystring: { task_id?: string; tag?: string; limit?: string } }>(`${API}/runs`, async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 500);
    return ok(await runs.list(req.query.task_id ?? "", req.query.tag ?? "", limit));
  });

  app.get<{ Params: { id: string } }>(`${API}/runs/:id`, async (req) => {
    const r = await runs.get(req.params.id);
    if (!r) throw new HttpError(404, "run not found");
    return ok(r);
  });

  return app;
}
