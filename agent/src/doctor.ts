/**
 * Self-check command (npm run doctor): verifies model configuration, all 4 CRMArena-Pro splits, snapshots, and Python baseline contract.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadCatalog } from "./agent/prompts.js";
import { AGENT_ROOT, loadConfig, loadDotenv, REPO_ROOT } from "./config.js";
import { resolveModel } from "./models.js";
import { CrmSqlite } from "./sandbox/crm/sqlite.js";
import { CrmTasks, SPLITS } from "./sandbox/crm/tasks.js";

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const model = resolveModel(config, process.argv[2] ?? "");
  if (!model) {
    console.error("[doctor] No LLM configured in .env (set LLM_*, DEEPSEEK_*, or RELAY_*)");
    process.exit(1);
  }

  const upstream = join(REPO_ROOT, "data", "external", "CRMArena", "crm_sandbox", "env", "env.py");
  if (!existsSync(upstream)) {
    console.error(`[doctor] Missing upstream CRMArena source: ${upstream} (run make baseline-source)`);
    process.exit(1);
  }

  const bank = new CrmTasks(config.crmDir);
  const counts = SPLITS.map((s) => `${s}=${bank.count(s)}`).join(", ");
  if (SPLITS.some((s) => !bank.count(s))) {
    console.error(`[doctor] Missing CRMArena-Pro dataset: ${counts} (run make docker-data or make crm-data)`);
    process.exit(1);
  }

  const sqlite = new CrmSqlite(config.crmDir);
  const b2b = await sqlite.status("b2b");
  const b2c = await sqlite.status("b2c");
  sqlite.close();
  if (!b2b.ok || !b2b.rows || !b2c.ok || !b2c.rows) {
    console.error("[doctor] Missing or unreadable SQLite snapshot (check data/crm and rebuild missing snapshots with make docker-data or make crm-sync)");
    process.exit(1);
  }
  for (const org of ["b2b", "b2c"]) {
    try {
      if (!loadCatalog(config.crmDir, org).objects.length) throw Error("empty catalog");
    } catch {
      console.error(`[doctor] Missing or invalid ${org}_catalog.json (run make docker-index or make crm-index)`);
      process.exit(1);
    }
  }

  const venvPy = process.env.CRM_PYTHON || join(REPO_ROOT, "data", ".react", "bin", "python");
  const py = existsSync(venvPy) ? venvPy : "python3";
  execFileSync(py, ["-B", join(AGENT_ROOT, "scripts", "test_baseline.py")], {
    env: { ...process.env, CRM_DATA: config.crmDir, PYTHONPATH: join(AGENT_ROOT, "scripts") },
    stdio: "ignore",
  });

  console.log(
    `[doctor] OK · model=${model.id} · splits(${counts}) · snapshots(b2b=${b2b.rows}, b2c=${b2c.rows}) · python=${py}`,
  );
}

void main();
