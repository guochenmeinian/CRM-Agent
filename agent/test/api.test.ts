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
  for (const url of ["/api/v1/runs/stream", "/api/v1/batches"]) {
    for (const harness of ["unknown", "crm-agent"]) {
      const bad = await app.inject({ method: "POST", url, payload: { harness } });
      assert.equal(bad.statusCode, 400);
    }
  }
  const post = async (payload: Record<string, unknown>) => {
    const stream = await app.inject({ method: "POST", url: "/api/v1/runs/stream", payload });
    const frame = stream.body.split("\n").find(line => line.includes('"type":"result"'));
    assert.ok(frame);
    return runs.get(JSON.parse(frame.slice(6)).record.run_id);
  };
  assert.equal((await post({ instruction: "Show orders" }))?.harness, "crm-pi");
  const first = await post({ instruction: "Find my leads", harness: "crmarena-react" });
  const next = await post({ instruction: "What are their names?", parent: first?.run_id, harness: "crm-core" });
  assert.equal(next?.harness, "crmarena-react"); // a thread keeps its harness
});

test("a stopped run keeps its steps, has no score, and does not replace the latest result", async (t) => {
  const dir = withTempCrmDir(t);
  const db = new MemoryDb();
  const runs = new RunStore(db);
  let started!: (id: string) => void;
  const running = new Promise<string>((r) => { started = r; });
  const app = buildApp({
    config: makeTestConfig(dir), bank: new CrmTasks(dir), sqlite: new CrmSqlite(dir), runs, db,
    exec: async (_task, _model, _dir, _timeout, params, emit) => {
      emit({ type: "step_start", step: 1 });
      emit({ type: "tool_end", seq: 1, tool: "SOQL", args: { query: "SELECT Id FROM Lead" }, turn: 1, ms: 5, ok: true, preview: "[]" });
      emit({ type: "step_start", step: 2 });
      emit({ type: "text", step: 2, delta: "Two leads so" });
      started("");
      return new Promise((_, reject) => params.signal!.addEventListener("abort", () => reject(params.signal!.reason)));
    },
  });
  t.after(() => app.close());
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/api/v1`;
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const reader = (await post("/runs/stream", { task_id: "b2b_0001" })).body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  const id = JSON.parse(first.split("\n")[0].slice(6)).run_id;
  await running;
  assert.deepEqual((await (await post(`/runs/${id}/cancel`, {})).json() as any).data, { cancelled: true });
  while (!(await reader.read()).done) { /* the stream still ends with the saved record */ }

  const rec = (await runs.get(id))!;
  assert.equal(rec.error, "Stopped");
  assert.equal(rec.score, null);
  assert.equal(rec.calls.length, 1);
  assert.equal(rec.traj.at(-1).text, "Two leads so");
  assert.equal((await runs.latestByTask()).size, 0);
  assert.deepEqual((await (await post(`/runs/${id}/cancel`, {})).json() as any).data, { cancelled: false });
});

test("a batch can run an explicit list of tasks of one split", async (t) => {
  const dir = withTempCrmDir(t);
  const db = new MemoryDb();
  const app = buildApp({ config: makeTestConfig(dir), bank: new CrmTasks(dir), sqlite: new CrmSqlite(dir), runs: new RunStore(db), db, exec: fakeBaselineRunner });
  t.after(() => app.close());
  const post = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/v1/batches", payload });
  assert.equal((await post({ split: "b2b", task_ids: ["b2b_interactive_0000"] })).statusCode, 400);
  assert.equal((await post({ split: "b2b", task_ids: "b2b_0001" })).statusCode, 400);
  const { tag } = (await post({ split: "b2b", task_category: "custom", task_ids: ["b2b_0002", "b2b_0001", "b2b_0002"] })).json().data;
  const saved = (await db.listBatches()).find((b) => b.tag === tag)!;
  assert.equal(saved.total, 2);
});
