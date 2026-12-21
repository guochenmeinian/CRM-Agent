/**
 * HTTP API: tasks, runs (SSE), threads, batches and the read-only snapshot browser.
 */
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { HarnessRunner } from "../harness/types.js";
import { batchTasks, batchTag, runBatch, STALE_MS } from "../harness/batch.js";
import { runTask } from "../harness/run.js";
import { catalog, publicModel, resolveModel, type ModelOption } from "../models.js";
import { langfuseProject } from "../obs/trace.js";
import { coreRank } from "../sandbox/crm/core12.js";
import type { CrmSqlite } from "../sandbox/crm/sqlite.js";
import {
  EVAL_MODES,
  isEvalMode,
  isOrgType,
  isSplit,
  ORG_TYPES,
  SPLITS,
  TASK_CATEGORIES,
  type CrmTask,
  type CrmTasks,
  type EvalMode,
  type OrgType,
} from "../sandbox/crm/tasks.js";
import type { Db } from "../store/db.js";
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
      harness: r.harness ?? "legacy",
      extensions: Boolean(r.extensions),
      model: r.model,
      split: r.split,
      task_category: r.task_category ?? "all",
      eval_mode: r.eval_mode ?? "aided",
      privacy_aware_prompt: Boolean(r.privacy_aware_prompt),
      limit_per_category: r.limit_per_category ?? null,
      limit: r.limit ?? null,
      created_at: r.created_at,
      n: rows.length,
      score: all.score ?? 0,
      business_score: all.business_score ?? null,
      confidentiality_score: all.confidentiality_score ?? null,
      completed_rate: all.completed_rate ?? 0,
      query_error_rate: all.query_error_rate ?? 0,
      by_skill: Object.fromEntries(
        Object.entries(r.summary?.by_skill ?? {}).map(([k, b]: [string, any]) => [k, { n: b.n, score: b.score }]),
      ),
      by_task: Object.fromEntries(
        Object.entries(r.summary?.by_task ?? {}).map(([k, b]: [string, any]) => [k, { n: b.n, score: b.score }]),
      ),
      by_metric: Object.fromEntries(
        Object.entries(r.summary?.by_metric ?? {}).map(([k, b]: [string, any]) => [k, { n: b.n, score: b.score }]),
      ),
      avg_steps: avg("steps"),
      avg_seconds: Math.round(avg("ms") / 100) / 10,
      avg_prompt: Math.round(rows.reduce((a, x) => a + (x.tokens?.prompt ?? 0), 0) / n),
      cost: all.cost ?? null,
      run_errors: all.run_errors ?? 0,
      wall_seconds: r.wall_seconds ?? null,
      status:
        r.status !== "running"
          ? "done"
          : Date.now() - Date.parse(r.updated_at ?? r.created_at) > STALE_MS
            ? "stopped"
            : "running",
      total: r.total ?? rows.length,
      tasks: Object.fromEntries(
        rows.map((x) => [
          x.task_id,
          {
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
  const { config, bank, sqlite, runs, db, exec, checkpointer } = deps;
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

  app.get(`${API}/env/status`, async () => {
    const out = [];
    for (const org of ORG_TYPES) {
      const st = await sqlite.status(org);
      out.push({
        org_type: org,
        ok: st.ok,
        tables: st.tables,
        rows: st.rows,
        url: st.ok ? `${org.toUpperCase()} (${st.tables} objects · ${st.rows.toLocaleString()} records)` : `Salesforce ${org.toUpperCase()} Org`,
      });
    }
    return ok(out);
  });

  app.get<{ Querystring: { split?: string; q?: string } }>(`${API}/tasks`, async (req) => {
    const { split = "", q = "" } = req.query;
    if (split && !isSplit(split)) throw new HttpError(400, `split 只能是 ${SPLITS.join(" / ")}`);
    const last = await runs.latestByTask();
    const needle = q.trim().toLowerCase();
    const rows = bank
      .list(split && isSplit(split) ? split : undefined)
      .filter((t) => !needle || t.query.toLowerCase().includes(needle) || t.task.toLowerCase().includes(needle) || t.id.toLowerCase().includes(needle))
      .map((t) => {
        const lr = last.get(t.id);
        return {
          id: t.id,
          idx: t.idx,
          core_rank: coreRank(t),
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
    return ok({ splits: SPLITS, categories: TASK_CATEGORIES, eval_modes: EVAL_MODES, tasks: rows });
  });

  app.get<{ Params: { id: string } }>(`${API}/tasks/:id`, async (req) => {
    return ok(taskOr404(req.params.id));
  });

  app.get<{ Querystring: { org?: string; task?: string } }>(`${API}/db`, async (req) => {
    let org: OrgType = "b2b";
    if (req.query.org && isOrgType(req.query.org)) org = req.query.org;
    else if (req.query.task && bank.get(req.query.task)) org = bank.get(req.query.task)!.org_type;
    return ok(await sqlite.apps(org));
  });

  app.get<{ Querystring: { org?: string; task?: string; table?: string; offset?: string; limit?: string; q?: string } }>(
    `${API}/db/table`,
    async (req) => {
      const { table = "", offset = "0", limit = "50", q = "" } = req.query;
      let org: OrgType = "b2b";
      if (req.query.org && isOrgType(req.query.org)) org = req.query.org;
      else if (req.query.task && bank.get(req.query.task)) org = bank.get(req.query.task)!.org_type;
      try {
        return ok(await sqlite.page(org, table, Number(offset) || 0, Number(limit) || 50, q.trim()));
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
      eval_modes: EVAL_MODES,
      concurrency: config.evalConcurrency,
      batches: await batches(db),
    });
  });

  const live = new Set<string>();
  app.post<{
    Body: {
      model?: string;
      split?: string;
      task_category?: string;
      eval_mode?: string;
      privacy_aware_prompt?: boolean;
      limit_per_category?: number;
      limit?: number;
      extensions?: boolean;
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
      extensions: Boolean(b.extensions),
    };
    if (opts.taskCategory === "core12") {
      opts.limitPerCategory ||= 3;
      if (![3, 10].includes(opts.limitPerCategory)) throw new HttpError(400, "core12 每类仅支持 3 或 10 题");
    }
    const selected = batchTasks(bank, opts);
    const tag = `${batchTag(opts)}_${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`;
    if (live.has(tag)) throw new HttpError(409, "该批次已在运行中");
    live.add(tag);
    void runBatch({ config, bank, store: runs, db, exec }, { ...opts, tag }, selected)
      .catch((e) => console.error(`[batch] ${tag} failed:`, e))
      .finally(() => live.delete(tag));
    return ok({ tag });
  });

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
      extensions?: boolean;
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
    const out = sse(reply);
    void runTask(
      { config, store: runs, exec },
      t,
      m,
      {
        emit: out.send,
        tag: b.tag ?? "ui",
        evalMode,
        privacyAwarePrompt: Boolean(b.privacy_aware_prompt),
        instruction: b.instruction,
        extensions: parent ? Boolean(parent.extensions) : Boolean(b.extensions),
        ...(parent ? { parent } : {}),
      },
    ).finally(out.end);
  });

  app.get<{ Params: { id: string } }>(`${API}/threads/:id`, async (req) => {
    const r = await runs.get(req.params.id);
    const turns = r ? await runs.thread(r.thread || r.run_id) : [];
    if (!turns.length) throw new HttpError(404, "thread not found");
    return ok(turns.map(({ context: _c, ...rest }) => rest));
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
    await checkpointer?.deleteThread(tid);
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
    const { context: _c, ...rest } = r;
    return ok(rest);
  });

  return app;
}
