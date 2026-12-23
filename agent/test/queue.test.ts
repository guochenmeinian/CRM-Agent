import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { consumeBatch, enqueueBatch } from "../src/harness/queue.js";
import { BASELINE } from "../src/harness/types.js";
import { CrmTasks } from "../src/sandbox/crm/tasks.js";
import { MemoryDb, PgDb, type Db } from "../src/store/db.js";
import { RunStore } from "../src/store/runs.js";
import { FAKE_MODEL, fakeBaselineRunner, makeTestConfig, withTempCrmDir } from "./fakes.js";

async function exercise(db: Db, other: Db, dir: string) {
  const config = makeTestConfig(dir);
  const bank = new CrmTasks(dir);
  const deps = { config, bank, db, store: new RunStore(db), exec: fakeBaselineRunner };
  const options = { model: FAKE_MODEL, split: "b2b" as const, concurrency: 1, harness: BASELINE };
  const ids = bank.list("b2b").map(t => t.id);
  const first = await enqueueBatch(deps, options, ids);
  const second = await enqueueBatch(deps, options, ids.slice(0, 1));
  assert.notEqual(first, second);
  const reports = await db.listBatches();
  assert.ok(reports.every(r => r.status === "queued"));
  assert.ok(!JSON.stringify(reports).includes(FAKE_MODEL.apiKey));
  let stop = false;
  let competing = true;
  await consumeBatch({ ...deps, exec: async (...args) => {
    competing = await other.consumeNextBatch(async () => {});
    stop = true;
    return fakeBaselineRunner(...args);
  } }, () => stop);
  assert.equal(competing, false);
  assert.equal((await deps.store.list("", first)).length, 1);
  const restarted = { ...deps, db: other, store: new RunStore(other) };
  await consumeBatch(restarted);
  assert.equal((await restarted.store.list("", first)).length, ids.length);
  assert.equal((await restarted.store.list("", second)).length, 0);
  assert.ok((await restarted.store.list("", first)).every(r => r.harness === BASELINE));
  await consumeBatch(restarted);
  assert.equal(await consumeBatch(restarted), false);
  assert.ok((await db.listBatches()).every(r => r.status === "done" && !r.job));
}

test("web queue serializes batches and resumes only missing tasks", async t => {
  const db = new MemoryDb();
  await exercise(db, db, withTempCrmDir(t));
});

const url = process.env.TEST_QUEUE_DATABASE_URL;
test("Postgres queue across two connection pools", { skip: !url }, async t => {
  const schema = "queue_test_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const scoped = new URL(url!);
  scoped.searchParams.set("options", "-c search_path=" + schema);
  const a = new PgDb(scoped.href);
  const b = new PgDb(scoped.href);
  try {
    await admin.query("create schema " + schema);
    await exercise(await a.init(), await b.init(), withTempCrmDir(t));
  } finally {
    await Promise.all([a.close(), b.close()]);
    await admin.query("drop schema if exists " + schema + " cascade");
    await admin.end();
  }
});
