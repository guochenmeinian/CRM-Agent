/**
 * Official CRMArena-Pro CLI evaluation runner (aligned with upstream run_tasks.py parameters):
 *
 *   Examples:
 *     npm run eval -- --list
 *     npm run eval -- --org_type b2b --limit 1
 *     npm run eval -- --org_type b2b --task_category lead_qualification --limit 5
 *     npm run eval -- --org_type b2b --interactive --per_category 1
 *     npm run eval -- --org_type b2b --task_category private_customer_information --privacy_aware_prompt
 *     npm run eval -- --org_type b2b --task_category core12 --per_category 5 --harness crmarena-react   # official baseline
 */
import { disabled } from "../pi/features.js";
import { closeRedis } from "../redis.js";
import { parseArgs } from "node:util";
import { loadConfig, loadDotenv } from "../config.js";
import { batchTag, batchTasks, runBatch, type summarize } from "../harness/batch.js";
import { CORE, PI, BASELINE, isHarness } from "../harness/types.js";
import { catalog, resolveModel } from "../models.js";
import { initTracing, shutdownTracing } from "../obs/trace.js";
import {
  CrmTasks,
  isEvalMode,
  isOrgType,
  isSplit,
  SPLITS,
  TASK_CATEGORIES,
  TASK_SKILL,
  type Split,
} from "../sandbox/crm/tasks.js";
import { MemoryDb, PgDb, type Db } from "../store/db.js";
import { RunStore } from "../store/runs.js";

const pct = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);

function printTable(s: ReturnType<typeof summarize>): void {
  console.log(
    `\n${"dimension".padEnd(34)} ${"n".padStart(4)} ${"score".padStart(8)} ${"done%".padStart(7)} `
      + `${"steps".padStart(6)} ${"q_err%".padStart(7)} ${"sec".padStart(6)}`,
  );
  const groups: Array<[string, any]> = [
    ...Object.entries(s.by_skill).map(([k, b]) => [`skill:${k}`, b] as [string, any]),
    ...Object.entries(s.by_metric).map(([k, b]) => [`metric:${k}`, b] as [string, any]),
    ...Object.entries(s.by_task).map(([k, b]) => [`task:${k}`, b] as [string, any]),
    ["OVERALL", s.overall],
  ];
  for (const [name, b] of groups) {
    if (!b.n) continue;
    console.log(
      `${name.slice(0, 34).padEnd(34)} ${String(b.n).padStart(4)} ${pct(b.score).padStart(8)} `
        + `${pct(b.completed_rate).padStart(7)} ${String(b.avg_steps).padStart(6)} ${pct(b.query_error_rate).padStart(7)} ${String(b.avg_seconds).padStart(6)}`,
    );
  }
  const o: any = s.overall;
  if (o.n) {
    console.log(
      `business_score=${pct(o.business_score)}  confidentiality_score=${pct(o.confidentiality_score)}  tokens=${JSON.stringify(o.tokens)}${o.cost != null ? `  cost=$${o.cost}` : ""}`,
    );
  }
}

function listDataset(crmDir: string): void {
  const bank = new CrmTasks(crmDir);
  console.log("\nOfficial Salesforce/CRMArenaPro Splits:");
  for (const sp of SPLITS) {
    console.log(`  ${sp.padEnd(18)} ${String(bank.count(sp)).padStart(5)} tasks`);
  }
  console.log(`\nOfficial 22 Task Categories (b2b split counts):`);
  const b2b = bank.list("b2b");
  for (const cat of TASK_CATEGORIES) {
    const rows = b2b.filter((t) => t.task === cat);
    const metric = rows[0]?.reward_metric ?? "—";
    const role = rows[0]?.agent_type ?? "—";
    console.log(
      `  ${cat.padEnd(34)} skill=${(TASK_SKILL[cat] ?? "").padEnd(16)} metric=${metric.padEnd(18)} agent_type=${role.padEnd(9)} n=${rows.length}`,
    );
  }
}

async function openDb(url: string): Promise<Db> {
  if (!url) return new MemoryDb();
  try {
    return await new PgDb(url).init();
  } catch {
    console.warn("[eval] Postgres unreachable, using in-memory summary for this run");
    return new MemoryDb();
  }
}

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const { values } = parseArgs({
    options: {
      split: { type: "string", default: "" },
      org_type: { type: "string", default: "b2b" },
      interactive: { type: "boolean", default: false },
      task_category: { type: "string", default: "all" },
      agent_eval_mode: { type: "string", default: "aided" },
      privacy_aware_prompt: { type: "boolean", default: false },
      per_category: { type: "string", default: "0" },
      limit: { type: "string", default: "0" },
      concurrency: { type: "string", default: "0" },
      without: { type: "string", default: "" },
      model: { type: "string", default: "" },
      tag: { type: "string", default: "" },
      resume: { type: "boolean", default: false },
      harness: { type: "string", default: PI },
      list: { type: "boolean", default: false },
    },
  });

  if (values.list) {
    listDataset(config.crmDir);
    return;
  }

  let split: Split;
  if (values.split) {
    if (!isSplit(values.split)) throw new Error(`--split must be one of ${SPLITS.join(", ")}`);
    split = values.split;
  } else {
    if (!isOrgType(values.org_type!)) throw new Error("--org_type must be b2b or b2c");
    split = (values.interactive ? `${values.org_type}_interactive` : values.org_type) as Split;
  }

  if (!isEvalMode(values.agent_eval_mode!)) throw new Error("--agent_eval_mode must be aided or default");

  const { harness } = values;
  if (values.without) {
    if (harness !== PI) throw Error("--without requires crm-pi");
    process.env.CRM_PI_WITHOUT = disabled(values.without);
  }
  if (!isHarness(harness)) throw new Error(`--harness must be ${PI} / ${CORE} or ${BASELINE}`);

  const model = resolveModel(config, values.model);
  if (!model) {
    throw new Error(
      values.model
        ? `Unknown model ${values.model}, configured: ${catalog(config).map((m) => m.id).join(", ")}`
        : "No model configured in .env (set LLM_*, DEEPSEEK_*, or RELAY_*)",
    );
  }

  initTracing(config.langfuse);
  const bank = new CrmTasks(config.crmDir);
  if (!bank.available) throw new Error("Missing CRMArena-Pro dataset; run `make crm-data` first");

  const db = await openDb(config.databaseUrl);
  const store = new RunStore(db);

  const opts = {
    model,
    split,
    taskCategory: values.task_category || "all",
    evalMode: values.agent_eval_mode,
    privacyAwarePrompt: Boolean(values.privacy_aware_prompt),
    limitPerCategory: Math.max(0, Number(values.per_category) || 0),
    limit: Math.max(0, Number(values.limit) || 0),
    concurrency: Math.max(1, Number(values.concurrency) || config.evalConcurrency),
    tag: values.tag || undefined,
    resume: values.resume,
    harness,
  };
  const tasks = batchTasks(bank, opts);
  const tag = batchTag(opts);
  console.log(
    `[eval] tag=${tag}  harness=${harness}  split=${split}  category=${opts.taskCategory}  eval_mode=${opts.evalMode}  privacy_aware=${opts.privacyAwarePrompt}  model=${model.id}  tasks=${tasks.length}`,
  );

  const out = await runBatch({ config, bank, store, db }, opts, tasks, (done, total, r) => {
    const status = r.error ? "ERR" : `score=${Number(r.score ?? 0).toFixed(2)}`;
    console.log(
      `  [${done}/${total}] ${r.task_id} ${status} steps=${r.steps} tools=${r.tool_calls} queries=${r.query_calls} ${(r.ms / 1000).toFixed(1)}s ${r.task}`,
    );
  });

  printTable(out.summary);
  await db.close();
  await shutdownTracing();
  if (!out.rows.length || out.rows.some(row => row.error)) process.exitCode = 1;
}

void main().finally(closeRedis).catch((e) => {
  console.error("[eval] failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
