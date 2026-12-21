import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "../src/config.js";
import { runBatch } from "../src/harness/batch.js";
import { runTask } from "../src/harness/run.js";
import { CrmTasks, SPLITS } from "../src/sandbox/crm/tasks.js";
import { MemoryDb } from "../src/store/db.js";
import { RunStore } from "../src/store/runs.js";
import { FAKE_MODEL, fakeBaselineRunner, makeTestConfig, withTempCrmDir } from "./fakes.js";

test("Official CRMArena-Pro runner & continuous F1 / exact_match / privacy_rejection aggregation", async (t) => {
  const dir = withTempCrmDir(t);
  const config = makeTestConfig(dir);
  const bank = new CrmTasks(dir);
  const db = new MemoryDb();
  const store = new RunStore(db);

  const task0 = bank.get("b2b_0000")!;
  assert.equal(task0.task, "lead_qualification");
  assert.equal(task0.agent_type, "internal");

  const rec = await runTask({ config, store, exec: fakeBaselineRunner }, task0, FAKE_MODEL, {
    tag: "t1",
    evalMode: "aided",
    privacyAwarePrompt: false,
  });
  assert.equal(rec.harness, "crmarena-react");
  assert.equal(rec.score, 1);
  assert.equal(rec.answer, "Authority");
  assert.equal(rec.tool_calls, 1);

  const batch = await runBatch(
    { config, bank, store, db, exec: fakeBaselineRunner },
    { model: FAKE_MODEL, split: "b2b", evalMode: "aided", privacyAwarePrompt: false, concurrency: 2, tag: "batch_b2b" },
  );
  assert.equal(batch.rows.length, 3);
  // Scores: 1.0 (exact_match) + 0.75 (continuous F1 on knowledge_qa) + 1.0 (privacy_rejection) = 2.75 / 3 = 0.9167
  assert.equal(batch.summary.overall.score, 0.9167);
  assert.equal(batch.summary.overall.business_score, 0.875);
  assert.equal(batch.summary.overall.confidentiality_score, 1);
});

test("All 4 official Salesforce/CRMArenaPro splits loaded (8,560 tasks)", () => {
  const realDir = resolve(REPO_ROOT, "data", "crm");
  if (!existsSync(resolve(realDir, "tasks_b2b.json"))) return;
  const bank = new CrmTasks(realDir);
  for (const sp of SPLITS) {
    assert.equal(bank.count(sp), 2140);
  }
  assert.equal(bank.load().size, 8560);
});

test("Core 12 selects nested, balanced batches across all four splits", async t => {
  const { CORE12, batchTasks } = await import("../src/harness/batch.js");
  const dir = resolve(REPO_ROOT, "data", "crm");
  if (!existsSync(resolve(dir, "tasks_b2b.json"))) return t.skip("dataset unavailable");
  const bank = new CrmTasks(dir);
  for (const split of SPLITS) {
    const options = { split, model: FAKE_MODEL, concurrency: 1, taskCategory: "core12" };
    const small = batchTasks(bank, { ...options, limitPerCategory: 3 });
    const large = batchTasks(bank, { ...options, limitPerCategory: 10 });
    assert.equal(small.length, 36);
    assert.equal(large.length, 120);
    assert.equal(new Set(large.map(q => q.id)).size, 120);
    assert.ok(large.every(q => q.split === split));
    assert.deepEqual(small, large.slice(0, 36));
    assert.deepEqual(batchTasks(bank, { ...options, limit: 1 }), small.slice(0, 1));
    for (const category of CORE12) {
      assert.equal(small.filter(q => q.task === category).length, 3);
      assert.equal(large.filter(q => q.task === category).length, 10);
    }
    assert.throws(() => batchTasks(bank, { ...options, limitPerCategory: 4 }));
  }
});
