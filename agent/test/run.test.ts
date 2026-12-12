/** 一道题的完整流程：借服务 → 载入 → Agent 跑一轮（代码落到 episode）→ 判分 → 释放 → 保存。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { runTask } from "../src/harness/run.js";
import { EnvPool } from "../src/sandbox/appworld/pool.js";
import { AppWorldTasks } from "../src/sandbox/appworld/tasks.js";
import { RunStore } from "../src/store/runs.js";
import { MemoryDb } from "../src/store/db.js";
import { appworldData, FakeAgent, FakeAppWorld, makeConfig, MODEL } from "./fakes.js";

const DATA = appworldData();
const bank = new AppWorldTasks(DATA);
const config = makeConfig({ appworldData: DATA });

test("runTask 端到端：提示词、交卷即结束、记录、费用、事件顺序", async () => {
  const env = new FakeAppWorld();
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const store = new RunStore(new MemoryDb());
  const agent = new FakeAgent([[
    ["tool", "execute", { code: "raise KeyError('x')" }],
    ["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }],
    ["tool", "execute", { code: "apis.supervisor.complete_task()" }],
    ["answer", "never reached"],
  ]]);
  const events: Array<Record<string, unknown>> = [];
  const rec = await runTask({ config, pool, runner: agent.runner, store }, bank.get("aaa1111_2")!, MODEL,
    { emit: (e) => events.push(e), tag: "t" });
  assert.ok(rec.passed && rec.completed);
  assert.equal(rec.answer, "");                                   // 交卷后不再调模型
  assert.deepEqual([rec.tool_calls, rec.tool_errors, rec.checks_passed, rec.checks_total], [3, 1, 2, 2]);
  assert.deepEqual([rec.split, rec.scenario, rec.difficulty], ["dev", "aaa1111", 2]);
  assert.equal(agent.seen[0].prompt, "Task: instruction of aaa1111_2");
  assert.deepEqual(agent.seen[0].tools, ["execute"]);
  assert.ok(agent.seen[0].systemPrompt.includes("Joyce Weav") && agent.seen[0].systemPrompt.includes("spotify (3)"));
  // 1 次模型调用：((1000-400)*1 + 400*0.1 + 50*2) / 1e6
  assert.equal(rec.cost, 740 / 1e6);
  assert.deepEqual(rec.tokens, { prompt: 1000, cache_read: 400, output: 50 });
  assert.deepEqual((await store.list()).map((r) => r.run_id), [rec.run_id]);
  assert.equal((await store.latestByTask("t")).get(rec.task_id)?.passed, true);
  const saved = (await store.get(rec.run_id))!;
  assert.equal(saved.calls[1].result, "liked");
  assert.equal(saved.instruction, "Like a song for aaa1111_2.");
  assert.equal(await store.get("../etc/passwd"), null);
  const types = events.map((e) => e.type);
  assert.equal(types[0], "status");
  assert.ok(types.includes("tool_start") && types.includes("step_end"));
  assert.deepEqual(types.slice(-2), ["verify", "result"]);
  assert.deepEqual(env.closed, ["aaa1111_2"]);
});

test("没交卷照样判分；Agent 出错、服务连不上都记进 record.error，不抛，服务照样还回池里", async () => {
  const env = new FakeAppWorld();
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const r0 = await runTask({ config, pool, runner: new FakeAgent([[["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }],
    ["answer", "I liked it."]]]).runner }, bank.get("aaa1111_1")!, MODEL);
  assert.deepEqual([r0.passed, r0.completed, r0.checks_passed, r0.answer], [false, false, 1, "I liked it."]);

  const r1 = await runTask({ config, pool, runner: new FakeAgent([[["fail", "agent error: boom"]]]).runner }, bank.get("aaa1111_1")!, MODEL);
  assert.equal(r1.error, "agent error: boom");
  assert.equal(r1.passed, false);

  const dead = new EnvPool(["http://127.0.0.1:9"], env.fetch);
  const r2 = await runTask({ config, pool: dead, runner: new FakeAgent([]).runner }, bank.get("aaa1111_1")!, MODEL);
  assert.ok(!r2.passed && /fetch failed/.test(r2.error));
  assert.ok(await dead.acquire());
});

test("自由提问：指令和原题不同就换成自己的、不判分，记录里存自己的指令", async () => {
  const env = new FakeAppWorld();
  const store = new RunStore(new MemoryDb());
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const agent = new FakeAgent([[["tool", "execute", { code: "apis.supervisor.complete_task()" }]]]);
  const events: Array<Record<string, unknown>> = [];
  const rec = await runTask({ config, pool, runner: agent.runner }, bank.get("aaa1111_1")!, MODEL,
    { emit: (e) => events.push(e), instruction: "  How many songs do I have?  ", changes: true });
  assert.equal(agent.seen[0].prompt, "Task: How many songs do I have?");
  assert.deepEqual([rec.free, rec.instruction, rec.checks_total, rec.passed, rec.completed], [true, "How many songs do I have?", 0, false, true]);
  assert.ok(!events.some((e) => e.type === "verify"));
  assert.deepEqual(rec.changes, []);                              // 没改数据
  const liked = await runTask({ config, pool, runner: new FakeAgent([[["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }],
    ["tool", "execute", { code: "apis.supervisor.complete_task()" }]]]).runner, store }, bank.get("aaa1111_2")!, MODEL, { changes: true });
  assert.deepEqual(liked.changes.map((c: { model: string }) => c.model), ["spotify.SongLike"]);
  assert.deepEqual((await store.get(liked.run_id))!.changes, liked.changes);   // 存得下、取得回
  assert.equal(rec.changes === undefined, false);
  // 和原题一样的指令照常判分
  const same = await runTask({ config, pool, runner: new FakeAgent([[["tool", "execute", { code: "apis.supervisor.complete_task()" }]]]).runner },
    bank.get("aaa1111_1")!, MODEL, { instruction: bank.get("aaa1111_1")!.instruction });
  assert.deepEqual([same.free, same.checks_total, same.changes], [false, 2, undefined]);   // 没要就不取
});
