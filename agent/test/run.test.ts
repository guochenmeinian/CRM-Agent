/** 一道题的完整流程：借服务 → 载入 → Agent 跑一轮（代码落到 episode）→ 判分 → 释放 → 保存。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { replayOf, runTask } from "../src/harness/run.js";
import { EnvPool } from "../src/sandbox/appworld/pool.js";
import { AppWorldTasks } from "../src/sandbox/appworld/tasks.js";
import { RunStore } from "../src/store/runs.js";
import { MemoryDb } from "../src/store/db.js";
import { appworldData, FakeAgent, FakeAppWorld, makeConfig, MODEL } from "./fakes.js";

const DATA = appworldData();
const bank = new AppWorldTasks(DATA);
const config = makeConfig({ appworldData: DATA });

const final = (output: string, message: string): ["answer", string] => ["answer", `<output>${output}</output>\n<message>${message}</message>`];

test("评测：执行 agent 做题 → 反思 → 答复里的 <output> 经评测适配器代交 → 官方判分；记录、费用、事件顺序", async () => {
  const env = new FakeAppWorld();
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const store = new RunStore(new MemoryDb());
  const agent = new FakeAgent([[
    ["tool", "execute", { code: "raise KeyError('x')" }],
    ["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }],
    final("", "Liked."),                                          // 第一次答复 → 反思
    final("", "I liked a song."),                                 // 反思后再答一次 → 结束
    ["answer", "never reached"],
  ]]);
  const events: Array<Record<string, unknown>> = [];
  const rec = await runTask({ config, pool, runner: agent.runner, store }, bank.get("aaa1111_2")!, MODEL,
    { emit: (e) => events.push(e), tag: "t" });
  assert.deepEqual(env.submits, [null]);                         // 不需要答案的题：代交 None，等同于 complete_task()
  assert.ok(rec.passed && rec.completed);
  assert.deepEqual([rec.agent, rec.answer, rec.message, rec.steps], ["react+reflect", "I liked a song.", "I liked a song.", 4]);
  assert.deepEqual([rec.tool_calls, rec.tool_errors, rec.checks_passed, rec.checks_total], [2, 1, 2, 2]);
  assert.deepEqual([rec.split, rec.scenario, rec.difficulty], ["dev", "aaa1111", 2]);
  // 执行 agent 的提示词：官方模板改了结束方式，最后一条是题目
  assert.ok(agent.seen[0].prompt.startsWith("Using these APIs, now generate code to solve the actual task:"));
  assert.ok(agent.seen[0].prompt.includes("My name is: Joyce Weav") && agent.seen[0].prompt.endsWith("Task: instruction of aaa1111_2\n\n"));
  assert.ok(agent.seen[0].preamble.startsWith("I am your supervisor") && agent.seen[0].preamble.includes("<output>23</output>"));
  // 4 次模型调用，每次 ((1000-400)*1 + 400*0.1 + 50*2) / 1e6
  assert.equal(rec.cost, (4 * 740) / 1e6);
  assert.deepEqual(rec.tokens, { prompt: 4000, cache_read: 1600, output: 200 });
  assert.deepEqual((await store.list()).map((r) => r.run_id), [rec.run_id]);
  assert.equal((await store.latestByTask("t")).get(rec.task_id)?.passed, true);
  const saved = (await store.get(rec.run_id))!;
  assert.equal(saved.calls[1].result, "liked");
  assert.equal(saved.message, "I liked a song.");
  assert.equal(saved.instruction, "Like a song for aaa1111_2.");
  assert.equal(await store.get("../etc/passwd"), null);
  const types = events.map((e) => e.type);
  assert.equal(types[0], "status");
  assert.ok(types.includes("tool_start") && types.includes("step_end"));
  assert.deepEqual(types.slice(-2), ["verify", "result"]);
  assert.deepEqual(env.closed, ["aaa1111_2"]);
});

test("消融：--agent official 是官方 ReAct（代码里自己交卷，不经适配器）；--agent react 不反思", async () => {
  const env = new FakeAppWorld();
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const agent = new FakeAgent([[["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }],
    ["tool", "execute", { code: "apis.supervisor.complete_task()" }], ["answer", "never reached"]]]);
  const rec = await runTask({ config, pool, runner: agent.runner }, bank.get("aaa1111_2")!, MODEL, { agent: "official" });
  assert.deepEqual([rec.agent, rec.passed, rec.completed, rec.steps, env.submits], ["official", true, true, 2, []]);
  assert.ok(agent.seen[0].preamble.includes("apis.supervisor.complete_task(answer=num_playlists)"));

  const plain = await runTask({ config, pool, runner: new FakeAgent([[["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }],
    final("", "Liked."), ["answer", "never reached"]]]).runner }, bank.get("aaa1111_2")!, MODEL, { agent: "react" });
  assert.deepEqual([plain.agent, plain.passed, plain.steps, plain.message, env.submits], ["react", true, 2, "Liked.", [null]]);
});

test("对话也能换执行 agent：选 official 时调度 agent 发的任务交给官方 ReAct，它自己交卷", async () => {
  const env = new FakeAppWorld();
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const agent = new FakeAgent([
    [["answer", "<task>Like song 1.</task>"], ["answer", "喜欢了。"]],
    [["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }], ["tool", "execute", { code: "apis.supervisor.complete_task()" }], ["answer", "never reached"]],
  ]);
  const rec = await runTask({ config, pool, runner: agent.runner }, bank.get("aaa1111_1")!, MODEL, { instruction: "Like a song.", agent: "official" });
  assert.deepEqual([rec.agent, rec.executor, rec.answer, rec.tasks.length, rec.tasks[0].error, env.submits], ["orchestrator", "official", "喜欢了。", 1, "", []]);
  assert.ok(agent.seen[1].preamble.includes("apis.supervisor.complete_task(answer=num_playlists)"));   // 官方模板
  // 跟进时换了也不算：沿用第一轮的执行 agent
  const next = await runTask({ config, pool, runner: new FakeAgent([[["answer", "好的。"]]]).runner }, bank.get("aaa1111_1")!, MODEL,
    { instruction: "thanks", parent: rec, agent: "react" });
  assert.equal(next.executor, "official");
});

test("没给出答复照样判分；Agent 出错、服务连不上都记进 record.error，不抛，服务照样还回池里", async () => {
  const env = new FakeAppWorld();
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const r0 = await runTask({ config, pool, runner: new FakeAgent([[["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }]]]).runner },
    bank.get("aaa1111_1")!, MODEL);
  assert.deepEqual([r0.passed, r0.completed, r0.checks_passed, env.submits], [false, false, 1, []]);

  const r1 = await runTask({ config, pool, runner: new FakeAgent([[["fail", "agent error: boom"]]]).runner }, bank.get("aaa1111_1")!, MODEL);
  assert.equal(r1.error, "agent error: boom");
  assert.equal(r1.passed, false);

  const dead = new EnvPool(["http://127.0.0.1:9"], env.fetch);
  const r2 = await runTask({ config, pool: dead, runner: new FakeAgent([]).runner }, bank.get("aaa1111_1")!, MODEL);
  assert.ok(!r2.passed && /fetch failed/.test(r2.error));
  assert.ok(await dead.acquire());
});

test("对话：调度 agent 把要操作应用的事写成 <task> 交给执行 agent，拿到结果再回复用户；不判分", async () => {
  const env = new FakeAppWorld();
  const store = new RunStore(new MemoryDb());
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const agent = new FakeAgent([
    [["answer", "<task>Count the songs in my Spotify library.</task>"], ["answer", "你有 3 首歌。"]],      // 调度
    [["tool", "execute", { code: "print(3)" }], final("3", "3 songs"), final("3", "You have 3 songs.")],    // 执行
  ]);
  const events: Array<Record<string, unknown>> = [];
  const rec = await runTask({ config, pool, runner: agent.runner, store }, bank.get("aaa1111_1")!, MODEL,
    { emit: (e) => events.push(e), instruction: "  How many songs do I have?  ", changes: true });
  assert.ok(agent.seen[0].system.includes("personal assistant of Joyce Weav") && agent.seen[0].prompt === "How many songs do I have?");
  assert.ok(agent.seen[1].prompt.endsWith("Task: Count the songs in my Spotify library.\n\n"));   // 执行 agent 只看到任务，看不到对话
  assert.deepEqual(env.retasks, ["Count the songs in my Spotify library."]);
  assert.deepEqual(rec.tasks, [{ instruction: "Count the songs in my Spotify library.", output: "3", message: "You have 3 songs.", steps: 3, error: "" }]);
  assert.deepEqual([rec.agent, rec.answer, rec.free, rec.instruction, rec.checks_total, rec.steps], ["orchestrator", "你有 3 首歌。", true, "How many songs do I have?", 0, 5]);
  assert.equal(rec.calls[0].turn, 2);                             // 步号全局：调度第 1 步，执行 agent 第 2-4 步，调度第 5 步
  assert.deepEqual(rec.transcript.map((t: { agent: string }) => t.agent),
    ["orchestrator", "orchestrator", "data", "data", "data", "data", "data", "data", "orchestrator", "orchestrator"]);
  assert.ok(!events.some((e) => e.type === "verify"));
  assert.deepEqual(env.submits, []);
  assert.deepEqual(rec.changes, []);
  assert.deepEqual((await store.get(rec.run_id))!.tasks, rec.tasks);

  // 打招呼：不发任务，一步回复，也不借环境
  const inits = env.inits.length;
  const hi = await runTask({ config, pool, runner: new FakeAgent([[["answer", "你好！"]]]).runner }, bank.get("aaa1111_1")!, MODEL, { instruction: "hi", changes: true });
  assert.deepEqual([hi.answer, hi.steps, hi.tool_calls, hi.tasks, hi.changes, env.inits.length], ["你好！", 1, 0, undefined, [], inits]);
  // 和原题一样的指令照常判分
  const same = await runTask({ config, pool, runner: new FakeAgent([[final("", "ok")]]).runner },
    bank.get("aaa1111_1")!, MODEL, { instruction: bank.get("aaa1111_1")!.instruction });
  assert.deepEqual([same.free, same.checks_total, same.changes], [false, 2, undefined]);   // 没要就不取
});

test("多轮：第二轮在新世界里先重放上一轮的代码，调度 agent 接着上一轮的上下文说", async () => {
  const env = new FakeAppWorld();
  const store = new RunStore(new MemoryDb());
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const agent = new FakeAgent([
    [["answer", "<task>Like song 1.</task>"], ["answer", "喜欢了。"]],
    [["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }], final("", "Liked."), final("", "Liked song 1.")],
    [["answer", "<task>How many songs did I like?</task>"], ["answer", "1 首。"]],
    [["tool", "execute", { code: "print(len(liked))" }], final("1", "One."), final("1", "You liked 1 song.")],
  ]);
  const deps = { config, pool, runner: agent.runner, store };
  const first = await runTask(deps, bank.get("aaa1111_1")!, MODEL, { instruction: "Like a song.", changes: true });
  assert.deepEqual([first.thread, first.parent, first.replay, first.context.length], [first.run_id, null, [], 4]);

  const events: Array<Record<string, unknown>> = [];
  const parent = (await store.get(first.run_id))!;
  const second = await runTask(deps, bank.get("aaa1111_1")!, MODEL,
    { parent, instruction: "How many songs did you like?", changes: true, emit: (e) => events.push(e) });
  // 调度 agent 接着第一轮的上下文；执行 agent 每个任务从头开始。第一轮的代码先在新世界里重放（不算这一轮的调用），所以改动是累计的一条
  assert.equal(agent.seen[2].history.length, 4);
  assert.equal(agent.seen[2].prompt, "How many songs did you like?");
  assert.deepEqual(agent.seen[3].history, []);
  assert.deepEqual(env.retasks, ["Like song 1.", "How many songs did I like?"]);
  assert.deepEqual(second.replay, ["apis.spotify.like_song(song_id=1)"]);
  assert.deepEqual(second.calls.map((c: { args: { code: string } }) => c.args.code), ["print(len(liked))"]);
  assert.deepEqual(second.changes.map((c: { counts: { added: number } }) => c.counts.added), [1]);
  assert.deepEqual([second.free, second.checks_total, second.answer, second.thread, second.parent],
    [true, 0, "1 首。", first.run_id, first.run_id]);
  assert.ok(!events.some((e) => e.type === "verify"));
  assert.ok(events.some((e) => e.type === "status" && e.stage === "replay"));
  assert.ok(!events.some((e) => e.type === "tool_start" && String((e.args as { code?: string })?.code).includes("like_song")));
  // 一段对话按先后取回
  assert.deepEqual((await store.thread(first.run_id)).map((r) => r.run_id), [first.run_id, second.run_id]);
  assert.equal(replayOf(second).length, 2);
  // 删整段对话：两轮都没了
  assert.equal(await store.deleteThread(first.run_id), 2);
  assert.deepEqual([await store.get(first.run_id), await store.get(second.run_id)], [null, null]);
});
