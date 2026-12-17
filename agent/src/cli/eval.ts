/**
 * 批量评测：AppWorld 一个数据集划分，每题借一个环境服务 → 代码 agent 跑 → 官方单元测试判分 → 汇总 TGC / SGC。
 * 题目直接在本进程里跑，不需要先起 agent 服务；环境服务要先起好（APPWORLD_URLS）。
 *
 * 用法：npm run eval -- --split dev --sample 15        # 按场景哈希抽 15 道（5 个场景 × 3 个变体），同样的 N 每次是同一批
 *       npm run eval -- --split dev --model turing/gpt-5.6-terra --tag terra --resume
 *       npm run eval -- --split dev --sample 15 --agent official   # 换执行 agent 的变体（agents/index.ts），同一批题对比 = 消融
 *       npm run eval -- --set holdout                              # 固定分层题集：learn / holdout / test（sandbox/appworld/sets.ts）
 * 输出：每题一条运行记录（Postgres sessions 表，kind = eval）；汇总一份批次报告（batches 表，按 tag）。
 * 选题、并发、存报告都在 harness/batch.ts，网页上的“新评测”用的是同一套。
 */
import { parseArgs } from "node:util";
import { loadConfig, loadDotenv } from "../config.js";
import { piRunner } from "../harness/loop.js";
import { AGENT_NAMES, DEFAULT_AGENT, isAgent } from "../harness/agents/index.js";
import { initTracing, shutdownTracing } from "../obs/trace.js";
import { batchTag, batchTasks, runBatch, type summarize } from "../harness/batch.js";
import { catalog, ModelRegistry, resolveModel } from "../models.js";
import { AppWorldTasks, isSplit, scenarioOf, SPLITS } from "../sandbox/appworld/tasks.js";
import { isSet, pickSet, SET_NAMES, SETS } from "../sandbox/appworld/sets.js";
import { EnvPool } from "../sandbox/appworld/pool.js";
import { RunStore } from "../store/runs.js";
import { PgDb } from "../store/db.js";

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

function printTable(s: ReturnType<typeof summarize>): void {
  console.log(`\n${"group".padEnd(8)} ${"n".padStart(4)} ${"TGC".padStart(7)} ${"SGC".padStart(7)} ${"tests".padStart(7)} ${"done%".padStart(6)} `
    + `${"steps".padStart(6)} ${"err%".padStart(6)} ${"sec".padStart(6)}`);
  const groups: Array<[string, unknown]> = [...Object.entries(s.by_difficulty).map(([d, b]) => [`diff ${d}`, b] as [string, unknown]), ["ALL", s.overall]];
  for (const [name, b] of groups) {
    const a = b as any;
    console.log(`${name.padEnd(8)} ${a.n ? `${String(a.n).padStart(4)} ${pct(a.tgc).padStart(7)} ${pct(a.sgc).padStart(7)} ${pct(a.check_rate).padStart(7)} `
      + `${pct(a.completed_rate).padStart(6)} ${a.avg_steps.toFixed(1).padStart(6)} ${pct(a.exec_error_rate).padStart(6)} ${a.avg_seconds.toFixed(1).padStart(6)}` : "   0"}`);
  }
  const o = s.overall as any;
  console.log(`tokens ${JSON.stringify(o.tokens)}${o.cost != null ? `  cost ${o.cost}` : ""}`);
}

/** --list：不跑题，只打印三套题集（场景、难度、涉及的应用、题面开头） */
function listSets(dataDir: string): void {
  const bank = new AppWorldTasks(dataDir);
  for (const name of SET_NAMES) {
    const tasks = pickSet(bank, name);
    const scen = new Map(tasks.map((t) => [scenarioOf(t.task_id), t]));
    console.log(`\n${name}  ${SETS[name].split}  ${scen.size} 个场景 ${tasks.length} 题  ${SETS[name].about}`);
    for (const [s, t] of scen) console.log(`  ${s}  d${t.difficulty ?? "-"}  ${(t.apps ?? []).filter((x) => !["supervisor", "api_docs"].includes(x)).join(",").padEnd(28)} ${t.instruction.slice(0, 70)}`);
  }
}

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  initTracing(config.langfuse);
  const { values: a } = parseArgs({ options: {
    split: { type: "string", default: "dev" }, limit: { type: "string", default: "0" }, concurrency: { type: "string", default: "0" },
    model: { type: "string", default: "" }, tag: { type: "string", default: "" },
    sample: { type: "string", default: "0" }, resume: { type: "boolean", default: false }, agent: { type: "string", default: DEFAULT_AGENT },
    set: { type: "string", default: "" }, list: { type: "boolean", default: false },
  } });
  if (a.set && !isSet(a.set)) throw new Error(`--set 只能是 ${SET_NAMES.join(" / ")}`);
  const set = a.set && isSet(a.set) ? a.set : undefined;
  if (set) a.split = SETS[set].split;
  if (!isAgent(a.agent!)) throw new Error(`--agent 只能是 ${AGENT_NAMES.join(" / ")}`);
  if (!isSplit(a.split!)) throw new Error(`--split 只能是 ${SPLITS.join(" / ")}`);
  if (a.list) return listSets(config.appworldData);
  const model = resolveModel(config, a.model);
  if (!model) throw new Error(`模型 ${a.model || "(默认)"} 不可用；已配置：${catalog(config).map((m) => m.id).join(", ")}`);
  if (!config.databaseUrl) throw new Error("DATABASE_URL 未配置：评测记录存在 Postgres 里");

  const bank = new AppWorldTasks(config.appworldData);
  if (!bank.available) throw new Error(`没找到 AppWorld 数据：${config.appworldData}（见 README 的准备步骤）`);
  const pool = await EnvPool.create(config.appworldUrls);
  const down = (await pool.status()).filter((s) => !s.ok);
  if (down.length) throw new Error(`环境服务连不上：${down.map((s) => s.url).join(", ")}`);
  const opts = { model, split: a.split, sample: Number(a.sample) || 0, limit: Number(a.limit) || 0,
    concurrency: Number(a.concurrency) || pool.size, tag: a.tag || undefined, resume: a.resume, agent: a.agent, set };
  const db = await new PgDb(config.databaseUrl).init();
  const store = new RunStore(db);
  const tasks = batchTasks(bank, opts);
  console.log(`tag=${batchTag(opts)} model=${model.id} agent=${opts.agent}  ${tasks.length} 题，${pool.size} 个环境服务，并发 ${opts.concurrency}`);

  const runner = piRunner(new ModelRegistry());
  const out = await runBatch({ config, bank, pool, runner, store, db }, opts, tasks, (rec, n, todo) => {
    console.log(`[${String(n).padStart(3)}/${todo}] ${rec.passed ? "PASS" : "fail"} ${rec.task_id.padEnd(12)} d${rec.difficulty ?? "-"}  `
      + `tests ${rec.checks_passed}/${rec.checks_total}  steps ${String(rec.steps).padStart(2)}  ${rec.completed ? "done" : "    "}  ${(rec.ms / 1000).toFixed(1).padStart(5)}s`
      + (rec.error ? `  ERR ${String(rec.error).slice(0, 80)}` : ""));
  });
  await shutdownTracing();
  printTable(out.summary);
  await db.close();
  console.log(`\n批次 ${out.tag} 已保存`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
