import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { buildApp } from "../src/api/server.js";
import { REPO_ROOT } from "../src/config.js";
import { CrmSqlite } from "../src/sandbox/crm/sqlite.js";
import { CrmTasks } from "../src/sandbox/crm/tasks.js";
import { MemoryDb } from "../src/store/db.js";
import { RunStore } from "../src/store/runs.js";
import { fakeBaselineRunner, makeTestConfig, withTempCrmDir } from "./fakes.js";

test("HTTP API: health, official tasks schema, SSE stream, and B2B/B2C snapshot browser", async (t) => {
  const dir = withTempCrmDir(t);
  const config = makeTestConfig(dir);
  const realCrm = resolve(REPO_ROOT, "data", "crm");
  const sqliteDir = existsSync(resolve(realCrm, "b2b.sqlite")) ? realCrm : dir;
  const sqlite = new CrmSqlite(sqliteDir);
  const bank = new CrmTasks(dir);
  const db = new MemoryDb();
  const runs = new RunStore(db);

  const app = buildApp({ config, bank, sqlite, runs, db, exec: fakeBaselineRunner });
  t.after(async () => {
    await app.close();
    sqlite.close();
  });

  const health = (await app.inject({ method: "GET", url: "/health" })).json() as {
    status: string;
    tasks: number;
    snapshots: { b2b: { ok: boolean } };
  };
  assert.equal(health.status, "ok");
  assert.equal(health.tasks, 4);

  if (health.snapshots.b2b.ok) {
    const dbApps = ((await app.inject({ method: "GET", url: "/api/v1/db?org=b2b" })).json() as {
      data: { tables: unknown[] }[];
    }).data;
    assert.equal(dbApps.reduce((a, g) => a + g.tables.length, 0), 27);
  }

  const streamRes = await app.inject({
    method: "POST",
    url: "/api/v1/runs/stream",
    payload: { task_id: "b2b_0001", eval_mode: "aided", privacy_aware_prompt: false },
  });
  assert.equal(streamRes.statusCode, 200);

  let runId = "";
  for (const chunk of streamRes.body.split("\n\n")) {
    const line = chunk.trim();
    if (!line.startsWith("data: ")) continue;
    const payload = line.slice(6);
    if (payload === "[DONE]") break;
    const ev = JSON.parse(payload);
    if (ev.type === "result") runId = ev.record.run_id;
  }
  assert.ok(runId);

  const rec = ((await app.inject({ method: "GET", url: `/api/v1/runs/${runId}` })).json() as {
    data: { score: number; reward: { f1: number } };
  }).data;
  assert.equal(rec.score, 0.75);
  assert.equal(rec.reward.f1, 0.75);
});
