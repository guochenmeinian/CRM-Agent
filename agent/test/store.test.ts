/**
 * 存储：KV 语义和锁（Redis）；评测记录（Postgres）。
 * 用 MemoryKV / MemoryDb + 可快进的时钟，不需要真的 Redis 和 Postgres；正式实现和它们是同一个接口。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryKV, withLock } from "../src/store/kv.js";
import { MemoryDb } from "../src/store/db.js";
import { RunStore } from "../src/store/runs.js";
import { Clock } from "./fakes.js";

test("KV：NX、过期、比较后删除", async () => {
  const clock = new Clock();
  const kv = new MemoryKV(clock.now);
  assert.equal(await kv.set("a", "1", { px: 1000, nx: true }), true);
  assert.equal(await kv.set("a", "2", { nx: true }), false);         // 已存在，NX 不写
  clock.advance(600);
  assert.equal(await kv.get("a"), "1");
  clock.advance(500);
  assert.equal(await kv.exists("a"), false);                         // 过期
  await kv.set("b", "tok1");
  assert.equal(await kv.delIfEquals("b", "tok2"), false);
  assert.equal(await kv.delIfEquals("b", "tok1"), true);
});

test("锁：同一把锁同时只能拿一次，过期后自动释放", async () => {
  const clock = new Clock();
  const kv = new MemoryKV(clock.now);
  const busy = () => new Error("busy");
  let inner: unknown;
  await withLock(kv, "L", 1000, busy, async () => {
    inner = await withLock(kv, "L", 1000, busy, async () => "got it").catch((e: Error) => e.message);
  });
  assert.equal(inner, "busy");
  assert.equal(await withLock(kv, "L", 1000, busy, async () => "free again"), "free again");
  // 持锁的进程“崩了”（没释放）：过期后别人能拿到
  await kv.set("L", "dead-owner", { px: 1000 });
  clock.advance(1001);
  assert.equal(await withLock(kv, "L", 1000, busy, async () => "after expiry"), "after expiry");
  // 上一个进程留下、还没过期的锁（重新部署时那一轮被打断）：直接接管
  await kv.set("L", "old-process:token", { px: 60_000 });
  assert.equal(await withLock(kv, "L", 1000, busy, async () => "taken over"), "taken over");
});

test("评测记录：摘要进列表，完整轨迹按 run_id 读回；id 不合法返回 null", async () => {
  const runs = new RunStore(new MemoryDb());
  const rec = { run_id: "a".repeat(32), task_id: "aaa1111_1", split: "dev", scenario: "aaa1111", instruction: "Like a song.",
    passed: true, completed: true, checks_passed: 2, checks_total: 2, calls: [{ seq: 1, tool: "execute" }], answer: "",
    system_prompt: "SYS", model: "m", tag: "t1", created_at: "2026-01-01T00:00:00" };
  await runs.save(rec);
  const [row] = await runs.list("", "t1");
  assert.deepEqual([row.task_id, row.split, row.passed, row.completed], ["aaa1111_1", "dev", true, true]);
  assert.ok(!("calls" in row));
  const full = (await runs.get(rec.run_id))!;
  assert.deepEqual([full.instruction, full.system_prompt, full.calls.length], ["Like a song.", "SYS", 1]);
  assert.equal(await runs.get("nope"), null);
});
