import { randomUUID } from "node:crypto";
import { resolveModel } from "../models.js";
import { batchTag, runBatch, type BatchDeps, type BatchOpts } from "./batch.js";
import { PI, isHarness } from "./types.js";

type Job = Omit<BatchOpts, "model"> & { ids: string[] };

export async function enqueueBatch({ db }: BatchDeps, opts: BatchOpts, ids: string[]) {
  const { model, ...options } = opts;
  const tag = `${batchTag(opts)}_${randomUUID()}`;
  const now = new Date().toISOString();
  const job: Job = { ...options, ids };
  // Same row stores progress and pending work. Completion removes job atomically.
  await db.saveBatch(tag, {
    tag, harness: opts.harness ?? PI, model: model.id, split: opts.split,
    task_category: opts.taskCategory, eval_mode: opts.evalMode, privacy_aware_prompt: opts.privacyAwarePrompt,
    limit_per_category: opts.limitPerCategory || null, limit: opts.limit || null,
    total: ids.length, tasks: [], created_at: now, updated_at: now, status: "queued", job,
  });
  return tag;
}

export function consumeBatch(deps: BatchDeps, stopping = () => false) {
  return deps.db.consumeNextBatch(async report => {
    const { job, ...initial } = report;
    const { ids, ...options } = job as Job;
    const model = resolveModel(deps.config, report.model);
    const tasks = ids.map(id => deps.bank.get(id));
    try {
      if (!isHarness(options.harness ?? report.harness)) throw new Error("Queued harness unavailable");
      if (!model || tasks.some(t => !t || t.split !== options.split)) {
        throw new Error("Queued model or tasks unavailable");
      }
      await runBatch(deps, { ...options, model, tag: report.tag, resume: true },
        tasks.map(t => t!), undefined, { createdAt: report.created_at, job, stopping });
    } catch (error) {
      console.error("[batch] failed", report.tag, error);
      const latest = (await deps.db.listBatches()).find(r => r.tag === report.tag) ?? initial;
      if (latest.status === "done") return;
      const failed: Record<string, unknown> = { ...latest, status: "failed", updated_at: new Date().toISOString() };
      delete failed.job;
      await deps.db.saveBatch(report.tag, failed);
    }
  });
}

export function batchWorker(deps: BatchDeps) {
  let active: Promise<void> | undefined;
  let closed = false;
  function wake() {
    if (active || closed) return;
    active = (async () => {
      while (!closed && await consumeBatch(deps, () => closed)) { /* drain in order */ }
    })().catch(error => console.error("[queue]", error)).finally(() => { active = undefined; });
  }
  const timer = setInterval(wake, 3000);
  timer.unref();
  return {
    wake,
    async close() {
      closed = true;
      clearInterval(timer);
      await active;
    },
  };
}
