import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "../src/config.js";
import { batchTasks, runBatch } from "../src/harness/batch.js";
import { runTask } from "../src/harness/run.js";
import { CORE12 } from "../src/sandbox/crm/core12.js";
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
  assert.equal(rec.harness, "crm-pi");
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

test("Core 12 selects disjoint, balanced batches across all four splits", async t => {
  const dir = resolve(REPO_ROOT, "data", "crm");
  if (!existsSync(resolve(dir, "tasks_b2b.json"))) return t.skip("dataset unavailable");
  const bank = new CrmTasks(dir);
  for (const split of SPLITS) {
    const options = { split, model: FAKE_MODEL, concurrency: 1, taskCategory: "core12" };
    const small = batchTasks(bank, { ...options, limitPerCategory: 5 });
    const large = batchTasks(bank, { ...options, limitPerCategory: 20 });
    assert.equal(small.length, 60);
    assert.equal(new Set(small.map(t => t.id)).size, 60);
    assert.equal(small.filter(t => t.revisedFrom != null).length, split === "b2b" ? 25 : 0);
    assert.equal(bank.list(split).length, 2140);
    assert.ok(bank.list(split).every(t => t.revisedFrom == null));
    if (split === "b2b") {
      const extended = batchTasks(bank, { ...options, limitPerCategory: 10 });
      assert.deepEqual(extended.slice(0, 60), small);
      assert.equal(new Set(extended.map(t => t.id)).size, 120);
      assert.ok(extended.every(t => bank.get(t.id) === t && !large.includes(t) && !("evidence" in t)));
      for (const cat of CORE12) assert.equal(extended.filter(t => t.task === cat).length, 10);
      assert.ok(!small.some(t => [630, 623, 1810].includes(t.idx)));
      assert.deepEqual(bank.get("b2b_0630")?.answer, [null]);
      assert.deepEqual(small.find(t => t.idx === 10630)?.answer, ["ka0Wt000000EnwvIAC"]);
      assert.ok(small.every(t => bank.get(t.id) === t));
      assert.ok(large.every(t => t.revisedFrom == null));
    }
    assert.equal(large.length, 240);
    assert.equal(new Set(large.map(q => q.id)).size, 240);
    assert.ok(large.every(q => q.split === split));
    assert.ok(!small.some(q => large.includes(q)));
    assert.deepEqual(batchTasks(bank, { ...options, limit: 1 }), small.slice(0, 1));
    assert.equal(new Set(small.slice(0, 12).map(q => q.task)).size, 12);
    for (const category of CORE12) {
      assert.equal(small.filter(q => q.task === category).length, 5);
      assert.equal(large.filter(q => q.task === category).length, 20);
    }
    assert.throws(() => batchTasks(bank, { ...options, limitPerCategory: 4 }));
  }
});
