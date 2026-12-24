/**
 * HTTP API: tasks, runs (SSE), threads, batches and the read-only snapshot browser.
 */
import { randomUUID } from "node:crypto";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { recordedStream, replay } from "../redis.js";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Config } from "../config.js";
import { CORE, PI, BASELINE, isHarness, type Harness, type HarnessRunner } from "../harness/types.js";
import { batchWorker, enqueueBatch } from "../harness/queue.js";
import { batchTasks, STALE_MS } from "../harness/batch.js";
import { reviewSignals } from "../harness/diagnostics.js";
import { runTask } from "../harness/run.js";
import { catalog, publicModel, resolveModel, type ModelOption } from "../models.js";
import { langfuseProject } from "../obs/trace.js";
import { CORE_SIZE, corePlace } from "../sandbox/crm/core12.js";
import type { CrmSqlite } from "../sandbox/crm/sqlite.js";
import {
  isEvalMode,
  isOrgType,
  isSplit,
  SPLITS,
  TASK_CATEGORIES,
  type CrmTask,
  type CrmTasks,
  type EvalMode,
  type OrgType,
} from "../sandbox/crm/tasks.js";
import type { Db } from "../store/db.js";
import type { ThreadStore } from "../pi/threads.js";
import type { RunStore } from "../store/runs.js";

export interface AppDeps {
  config: Config;
  bank: CrmTasks;
  sqlite: CrmSqlite;
  runs: RunStore;
  db: Db;
  exec?: HarnessRunner;
  /** Saved graph state of web threads; deleted together with the thread. */
  checkpointer?: BaseCheckpointSaver;
  /** The same for threads of the pi agent. */
  threads?: ThreadStore;
  resultStore?: import("../agent/tools/store.js").ResultStore;
}

const ok = (data: unknown) => ({ code: 0, message: "ok", data });

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function harnessOf(value: unknown): Harness {
  if (value === undefined) return PI;
  if (!isHarness(value)) throw new HttpError(400, `harness 只能是 ${PI} / ${CORE} / ${BASELINE}`);
  return value;
}

const orgOf = (value?: string): OrgType => (value && isOrgType(value) ? value : "b2b");

type Event = Record<string, unknown>;

async function batches(db: Db) {
  const out = [];
  for (const r of await db.listBatches()) {
    if (!isSplit(r.split)) continue;
    const rows: Array<Record<string, any>> = r.tasks ?? [];
    const n = rows.length || 1;
    const avg = (k: string) => Math.round((rows.reduce((a, x) => a + (Number(x[k]) || 0), 0) / n) * 10) / 10;
    const all = r.summary?.overall ?? {};
    out.push({
      tag: r.tag,
      harness: r.harness,
      model: r.model,
      split: r.split,
      task_category: r.task_category ?? "all",
      eval_mode: r.eval_mode ?? "aided",
      privacy_aware_prompt: Boolean(r.privacy_aware_prompt),
      created_at: r.created_at,
      n: rows.length,
      judge: r.summary?.judge ?? null,
      without: r.summary?.without ?? "",
      score: all.score ?? 0,
      business_score: all.business_score ?? null,
      confidentiality_score: all.confidentiality_score ?? null,
      completed_rate: all.completed_rate ?? 0,
      query_error_rate: all.query_error_rate ?? 0,
      by_skill: Object.fromEntries(
        Object.entries(r.summary?.by_skill ?? {}).map(([k, b]: [string, any]) => [k, { n: b.n, score: b.score }]),
      ),
      avg_steps: avg("steps"),
      avg_seconds: Math.round(avg("ms") / 100) / 10,
      avg_prompt: Math.round(rows.reduce((a, x) => a + (x.tokens?.prompt ?? 0), 0) / n),
      cost: all.cost ?? null,
      run_errors: all.run_errors ?? 0,
      status:
        r.status === "queued" || r.status === "failed" || r.job ? r.status : r.status !== "running"
          ? "done"
          : Date.now() - Date.parse(r.updated_at ?? r.created_at) > STALE_MS
            ? "stopped"
            : "running",
      total: r.total ?? rows.length,
      tasks: Object.fromEntries(
        rows.map((x) => [
          x.task_id,
          {
            signals: reviewSignals(x),
            score: Number(x.score) || 0,
            reward: x.reward ?? null,
            run_id: x.run_id,
            trace_id: x.trace_id || null,
            query_calls: x.query_calls ?? null,
            tool_calls: x.tool_calls ?? null,
            error: !!x.error,
            steps: x.steps ?? 0,
            completed: !!x.completed,
            task: x.task ?? "",
            reward_metric: x.reward_metric ?? "exact_match",
          },
        ]),
      ),
    });
  }
  return out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

function sse(reply: FastifyReply) {
  reply.hijack();
  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
  });
  const alive = () => !reply.raw.writableEnded && !reply.raw.destroyed;
  return {
    send: (ev: Event) => {
      if (alive()) reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
    },
    end: () => {
      if (alive()) {
        reply.raw.write("data: [DONE]\n\n");
        reply.raw.end();
      }
    },
  };
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { config, bank, sqlite, runs, db, exec, checkpointer, threads } = deps;
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 });
  const API = "/api/v1";

  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && config.corsOrigins.includes(origin)) {
      reply
        .header("Access-Control-Allow-Origin", origin)
        .header("Access-Control-Allow-Headers", "*")
        .header("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    }
  });
  app.options("/*", async (_req, reply) => reply.code(204).send());

  app.setErrorHandler((e, _req, reply) => {
    const err = e instanceof Error ? e : new Error(String(e));
    const status = err instanceof HttpError ? err.status : (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) console.error("[api]", err);
    reply.code(status).send({ detail: err.message });
  });

  const model = (id?: string | null): ModelOption => {
    const m = resolveModel(config, id ?? "");
    if (!m) throw new HttpError(id ? 400 : 503, id ? `未知模型 ${id}` : "未配置模型（请在 .env 中配置 LLM_* 或 DEEPSEEK_*）");
    return m;
  };

  const taskOr404 = (id: string): CrmTask => {
    const t = bank.get(id);
    if (!t) throw new HttpError(404, "task not found");
    return t;
  };

  app.get("/health", async () => {
    let store = "up";
    try {
      await db.listBatches();
    } catch {
      store = "down";
    }
    const b2b = await sqlite.status("b2b");
    const b2c = await sqlite.status("b2c");
    return { status: "ok", llm: catalog(config).length > 0, tasks: bank.load().size, snapshots: { b2b, b2c }, store };
  });

  app.get(`${API}/models`, async () => {
    const def = resolveModel(config);
    return ok(catalog(config).map((m) => publicModel(m, m.id === def?.id)));
  });

  app.get(`${API}/obs`, async () => {
    const pid = config.langfuse && config.langfuseUi ? await langfuseProject() : null;
    const project = pid ? `${config.langfuseUi.replace(/\/$/, "")}/project/${pid}` : null;
    return ok({ sessions: project ? `${project}/sessions/` : null, project });
  });

  app.get<{ Querystring: { split?: string } }>(`${API}/tasks`, async (req) => {
    const { split = "" } = req.query;
    if (split && !isSplit(split)) throw new HttpError(400, `split 只能是 ${SPLITS.join(" / ")}`);
    const last = await runs.latestByTask();
    const rows = bank
      .catalog(split && isSplit(split) ? split : undefined)
      .map((t) => {
        const lr = last.get(t.id);
        return {
          id: t.id,
          idx: t.idx,
          core: corePlace(t),
          revisedFrom: t.revisedFrom,
          split: t.split,
          org_type: t.org_type,
          interactive: t.interactive,
          task: t.task,
          skill: t.skill,
          agent_type: t.agent_type,
          reward_metric: t.reward_metric,
          query: t.query,
          last_run: lr
            ? {
                run_id: lr.run_id,
                score: Number(lr.score) || 0,
                model: lr.model,
              }
            : null,
        };
      });
    return ok({ tasks: rows });
  });

  app.get<{ Params: { id: string } }>(`${API}/tasks/:id`, async (req) => {
    return ok(taskOr404(req.params.id));
  });

  app.get<{ Querystring: { org?: string } }>(`${API}/db`, async (req) => ok(await sqlite.apps(orgOf(req.query.org))));

  app.get<{ Querystring: { org?: string; table?: string; offset?: string; limit?: string; q?: string } }>(
    `${API}/db/table`,
    async (req) => {
      const { table = "", offset = "0", limit = "50", q = "" } = req.query;
      try {
        return ok(await sqlite.page(orgOf(req.query.org), table, Number(offset) || 0, Number(limit) || 50, q.trim()));
      } catch (e) {
        throw new HttpError(404, e instanceof Error ? e.message : String(e));
      }
    },
  );

  app.get(`${API}/batches`, async () => {
    const counts = Object.fromEntries(SPLITS.map((s) => [s, bank.count(s)]));
    return ok({
      splits: counts,
      categories: TASK_CATEGORIES,
      batches: await batches(db),
    });
  });

  const batchDeps = { config, bank, store: runs, db, exec };
  const worker = batchWorker(batchDeps);
  app.addHook("onReady", async () => worker.wake());
  app.addHook("onClose", async () => worker.close());
  app.post<{
    Body: {
      model?: string;
      split?: string;
      task_category?: string;
      eval_mode?: string;
      privacy_aware_prompt?: boolean;
      limit_per_category?: number;
      limit?: number;
      harness?: string;
      /** Run exactly these tasks. They must belong to the split. */
      task_ids?: string[];
    };
  }>(`${API}/batches`, async (req) => {
    const b = req.body ?? {};
    const split = b.split ?? "b2b";
    if (!isSplit(split)) throw new HttpError(400, `split 只能是 ${SPLITS.join(" / ")}`);
    const evalMode: EvalMode = b.eval_mode && isEvalMode(b.eval_mode) ? b.eval_mode : "aided";
    const opts = {
      model: model(b.model),
      split,
      taskCategory: b.task_category?.trim() || "all",
      evalMode,
      privacyAwarePrompt: Boolean(b.privacy_aware_prompt),
      limitPerCategory: Math.max(0, Number(b.limit_per_category) || 0),
      limit: Math.max(0, Number(b.limit) || 0),
      concurrency: config.evalConcurrency,
      harness: harnessOf(b.harness),
    };
    if (opts.taskCategory === "core12") {
      opts.limitPerCategory ||= 5;
      if (opts.limitPerCategory === 10 && split !== "b2b") throw new HttpError(400, "120 题仅支持 B2B 单轮");
      if (!CORE_SIZE[opts.limitPerCategory]) throw new HttpError(400, "core12 每类仅支持 5、10 或 20 题");
    }
    if (b.task_ids !== undefined && !(Array.isArray(b.task_ids) && b.task_ids.every((id) => typeof id === "string"))) {
      throw new HttpError(400, "task_ids 必须是题号数组");
    }
    const selected = b.task_ids ? [...new Set(b.task_ids)].map(taskOr404) : batchTasks(bank, opts);
    if (selected.some((t) => t.split !== split)) throw new HttpError(400, "task_ids 必须属于同一个 split");
    if (!selected.length) throw new HttpError(400, "没有符合条件的评测题");
    const tag = await enqueueBatch(batchDeps, opts, selected.map(t => t.id));
    worker.wake();
    return ok({ tag });
  });

  /** Web runs in progress. A closed connection does not stop a run, only a cancel request does. */
  const active = new Map<string, AbortController>();

  app.post<{
    Body: {
      task_id?: string;
      org_type?: string;
      model?: string;
      tag?: string;
      eval_mode?: string;
      privacy_aware_prompt?: boolean;
      instruction?: string;
      parent?: string;
      harness?: string;
    };
  }>(`${API}/runs/stream`, async (req, reply) => {
    const b = req.body ?? {};
    const parent = b.parent ? await runs.get(b.parent) : null;
    if (b.parent && !parent) throw new HttpError(404, "run not found");
    if (parent && !b.instruction?.trim()) throw new HttpError(400, "跟进对话需要填写内容");
    const defaultId = b.org_type === "b2c" ? "b2c_0000" : "b2b_0000";
    const t = taskOr404(parent?.task_id ?? b.task_id ?? defaultId);
    const evalMode: EvalMode = b.eval_mode && isEvalMode(b.eval_mode) ? b.eval_mode : "aided";
    const m = model(b.model);
    // A follow-up continues the thread's saved state, so it keeps the harness of the first turn.
    if (parent?.harness && !isHarness(parent.harness)) {
      throw new HttpError(409, "历史配置已停用，请新建对话");
    }
    const harness = harnessOf(parent ? parent.harness ?? BASELINE : b.harness);
    const out = recordedStream(sse(reply));
    const id = randomUUID().replaceAll("-", "");
    const control = new AbortController();
    active.set(id, control);
    void runTask(
      { config, store: runs, exec },
      t,
      m,
      {
        id,
        signal: control.signal,
        emit: out.send,
        tag: b.tag ?? "ui",
        evalMode,
        privacyAwarePrompt: Boolean(b.privacy_aware_prompt),
        instruction: b.instruction,
        harness,
        ...(parent ? { parent } : {}),
      },
    ).finally(() => {
      active.delete(id);
      out.end();
    });
  });

  app.post<{ Params: { id: string } }>(`${API}/runs/:id/cancel`, async (req) => {
    const control = active.get(req.params.id);
    control?.abort();
    return ok({ cancelled: Boolean(control) });
  });

  app.post<{ Body: { stream: string; cursor: string } }>(`${API}/runs/replay`, async req => {
    const { stream, cursor } = req.body ?? {};
    if (!/^[a-f0-9-]{36}$/.test(stream) || !/^\d{1,20}-\d{1,20}$/.test(cursor)) {
      throw new HttpError(400, "Invalid stream cursor");
    }
    const events = await replay(stream, cursor);
    if (!events) throw new HttpError(410, "Event history unavailable");
    return ok(events);
  });

  app.get<{ Params: { id: string } }>(`${API}/threads/:id`, async (req) => {
    const r = await runs.get(req.params.id);
    const turns = r ? await runs.thread(r.thread || r.run_id) : [];
    if (!turns.length) throw new HttpError(404, "thread not found");
    return ok(turns);
  });

  app.get<{ Querystring: { task_id?: string; tag?: string; limit?: string } }>(`${API}/runs`, async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 500);
    return ok(await runs.list(req.query.task_id ?? "", req.query.tag ?? "", limit));
  });

  const dropThread = async (id: string) => {
    const r = await runs.get(id);
    if (!r) throw new HttpError(404, "run not found");
    if (r.tag !== "ui") throw new HttpError(400, "批量评测记录不能在此删除");
    const tid = String(r.thread || r.run_id);
    await deps.resultStore?.deleteThread(tid);
    await checkpointer?.deleteThread(tid);
    await threads?.deleteThread(tid);
    return runs.deleteThread(tid);
  };

  app.delete<{ Params: { id: string } }>(`${API}/threads/:id`, async (req) => ok({ deleted: await dropThread(req.params.id) }));

  app.post<{ Body: { ids?: string[] } }>(`${API}/threads/delete`, async (req) => {
    const ids = [...new Set((req.body?.ids ?? []).filter((x) => typeof x === "string"))];
    if (!ids.length || ids.length > 500) throw new HttpError(400, "ids 数量应在 1 到 500 之间");
    for (const id of ids) {
      const r = await runs.get(id);
      if (!r) throw new HttpError(404, `run not found: ${id}`);
      if (r.tag !== "ui") throw new HttpError(400, "批量评测记录不能在此删除");
    }
    let deleted = 0;
    for (const id of ids) deleted += await dropThread(id).catch(() => 0);
    return ok({ deleted });
  });

  app.get<{ Params: { id: string } }>(`${API}/runs/:id`, async (req) => {
    const r = await runs.get(req.params.id);
    if (!r) throw new HttpError(404, "run not found");
    return ok(r);
  });

  return app;
}
