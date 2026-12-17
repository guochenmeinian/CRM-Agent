/**
 * 存储：评测记录（Postgres）。用 MemoryDb，不需要真的 Postgres；正式实现和它是同一个接口。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryDb } from "../src/store/db.js";
import { RunStore } from "../src/store/runs.js";

test("评测记录：摘要进列表，完整轨迹按 run_id 读回；id 不合法返回 null", async () => {
  const runs = new RunStore(new MemoryDb());
  const rec = { run_id: "a".repeat(32), task_id: "aaa1111_1", split: "dev", scenario: "aaa1111", instruction: "Like a song.",
    passed: true, completed: true, checks_passed: 2, checks_total: 2, calls: [{ seq: 1, tool: "execute" }], answer: "",
    prompt: "SYS", model: "m", tag: "t1", created_at: "2026-01-01T00:00:00" };
  await runs.save(rec);
  const [row] = await runs.list("", "t1");
  assert.deepEqual([row.task_id, row.split, row.passed, row.completed], ["aaa1111_1", "dev", true, true]);
  assert.ok(!("calls" in row));
  const full = (await runs.get(rec.run_id))!;
  assert.deepEqual([full.instruction, full.prompt, full.calls.length], ["Like a song.", "SYS", 1]);
  assert.equal(await runs.get("nope"), null);
});
