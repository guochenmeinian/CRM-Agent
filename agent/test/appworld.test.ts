/** 沙盒层：题库、环境服务池、客户端、一道题的 episode；代码 agent 的提示词。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppWorldTasks, sampleTasks, scenarioOf } from "../src/sandbox/appworld/tasks.js";
import { EnvPool, expand } from "../src/sandbox/appworld/pool.js";
import { AppWorldClient, AppWorldError } from "../src/sandbox/appworld/client.js";
import { AppWorldEpisode, EXECUTE } from "../src/sandbox/appworld/episode.js";
import { apiCatalog, coderPrompt } from "../src/agents/coder.js";
import { appworldData, FakeAppWorld } from "./fakes.js";

test("题库：按划分列题，带难度和应用；测试集没有标准解法", () => {
  const bank = new AppWorldTasks(appworldData());
  assert.ok(bank.available);
  assert.deepEqual(bank.list("dev").map((t) => [t.task_id, t.difficulty]), [["aaa1111_1", 1], ["aaa1111_2", 2], ["bbb2222_1", 3]]);
  const t = bank.get("ccc3333_1")!;
  assert.equal(t.split, "test_normal");
  assert.equal(t.difficulty, undefined);
  assert.equal(bank.solution("ccc3333_1"), null);
  assert.match(bank.solution("aaa1111_1")!, /like_song/);
  assert.equal(bank.get("aaa1111_1")!.supervisor.email, "joyce@example.com");
  assert.equal(new AppWorldTasks("/nonexistent").available, false);
});

test("抽样：同一个场景的变体一起进，结果稳定", () => {
  const tasks = ["a_1", "a_2", "a_3", "b_1", "b_2", "b_3", "c_1"].map((task_id) => ({ task_id }));
  assert.equal(scenarioOf("82e2fac_3"), "82e2fac");
  const s = sampleTasks(tasks, 3);
  assert.equal(s.length, 3);
  assert.equal(new Set(s.map((t) => scenarioOf(t.task_id))).size, 1);
  assert.deepEqual(sampleTasks(tasks, 3), s);
  assert.equal(sampleTasks(tasks, 0), tasks);
});

test("服务池：借完了排队，归还后交给排队的", async () => {
  const pool = new EnvPool(["http://a:1", "http://b:1"]);
  const x = await pool.acquire(), y = await pool.acquire();
  let got: AppWorldClient | null = null;
  const waiting = pool.acquire().then((c) => { got = c; });
  await new Promise((r) => setImmediate(r));
  assert.equal(got, null);
  pool.release(x);
  await waiting;
  assert.equal(got, x);
  pool.release(y);
  await assert.rejects(new EnvPool([]).acquire(), /APPWORLD_URLS/);
});

test("服务名展开成每个副本的地址；本机和 IP 原样保留", async () => {
  const lookup = (async () => [{ address: "10.0.0.2", family: 4 }, { address: "10.0.0.3", family: 4 }]) as never;
  assert.deepEqual(await expand(["http://appworld:9000", "http://localhost:9101/", "http://10.1.1.1:9000"], lookup),
    ["http://10.0.0.2:9000", "http://10.0.0.3:9000", "http://localhost:9101", "http://10.1.1.1:9000"]);
});

test("客户端：HTTP 错误和连不上都抛 AppWorldError", async () => {
  const env = new FakeAppWorld();
  await assert.rejects(new AppWorldClient("http://env:1", env.fetch).initialize("BAD ID", "x"), AppWorldError);
  await assert.rejects(new AppWorldClient("http://127.0.0.1:9", env.fetch).execute("a_1", "1"), /fetch failed/);
  assert.equal(await new AppWorldClient("http://127.0.0.1:9", env.fetch).health(), false);
});

test("episode：载入 → 执行（出错 ok = false）→ 交卷就要求结束 → 判分 → 释放服务", async () => {
  const env = new FakeAppWorld();
  const pool = new EnvPool(["http://env:1"], env.fetch);
  const task = new AppWorldTasks(appworldData()).get("aaa1111_1")!;
  const ep = new AppWorldEpisode(task, pool, "r1");
  const events: string[] = [];
  ep.emit = (e) => events.push(String(e.type));
  const brief = await ep.setup();
  assert.equal(brief.supervisor.first_name, "Joyce");
  assert.deepEqual(ep.toolSpecs().map((t) => t.name), [EXECUTE]);

  const bad = await ep.callTool(EXECUTE, { code: "raise ValueError()" }, 1);
  assert.ok(!bad.ok && bad.text.startsWith("Execution failed.") && !bad.terminate);
  assert.equal((await ep.callTool(EXECUTE, { code: " " }, 1)).ok, false);
  assert.equal((await ep.callTool("nope", {}, 1)).text, "unknown tool: nope");
  const liked = await ep.callTool(EXECUTE, { code: "apis.spotify.like_song(song_id=1)" }, 2);
  assert.deepEqual([liked.ok, liked.text, liked.terminate], [true, "liked", undefined]);
  assert.equal((await ep.callTool(EXECUTE, { code: "x = 1" }, 3)).text, "(no output)");
  const done = await ep.callTool(EXECUTE, { code: "apis.supervisor.complete_task()" }, 4);
  assert.equal(done.terminate, true);
  assert.ok(ep.completed);

  const checks = await ep.evaluate();
  assert.deepEqual(checks.map((c) => [c.name, c.passed]), [["liked exactly one song", true], ["task completed", true]]);
  assert.ok(ep.passed);
  assert.equal(ep.calls.length, 6);
  assert.deepEqual(ep.calls.map((c) => c.ok), [false, false, false, true, true, true]);
  await ep.teardown();
  await ep.teardown();                                      // 重复调不出错
  assert.deepEqual(env.closed, ["aaa1111_1"]);
  assert.ok(await pool.acquire());                          // 服务还回池里了
  assert.deepEqual(events.slice(0, 3), ["status", "status", "status"]);
  assert.ok(events.includes("verify"));
});

test("setup 的参数原样传给 /initialize（标准解法用 raise_on_failure = false）", async () => {
  const env = new FakeAppWorld();
  const ep = new AppWorldEpisode(new AppWorldTasks(appworldData()).get("aaa1111_1")!, new EnvPool(["http://env:1"], env.fetch), "r2");
  await ep.setup({ raise_on_failure: false });
  assert.equal(env.inits[0].raise_on_failure, false);
  assert.equal(env.inits[0].experiment_name, "oa-r2");
  await ep.teardown();
});

test("代码 agent 的提示词：API 目录每个应用一行（不含 api_docs），主管和时间在最后", () => {
  const dir = appworldData();
  assert.equal(apiCatalog(dir), "spotify (3): login, like_song, show_liked_songs\nsupervisor (2): show_profile, complete_task");
  const p = coderPrompt(dir, { task_id: "aaa1111_1", instruction: "x", datetime: "2023-05-18T12:00:00",
    supervisor: { first_name: "Joyce", last_name: "Weav", email: "joyce@example.com", phone_number: "3155673041" } });
  assert.ok(p.includes("spotify (3): login"));
  assert.ok(!p.includes("{{"));
  assert.ok(p.indexOf("Joyce Weav") > p.indexOf("# Finishing"));
  assert.ok(p.trimEnd().includes("Right now it is 2023-05-18T12:00:00."));
});

test("场景数据：INSERT 还原成行，UPDATE/DELETE 记哪行改了什么；不含 supervisor、api_docs、_fts、record_hash", () => {
  const bank = new AppWorldTasks(appworldData());
  assert.deepEqual(bank.seed("aaa1111_1"), [
    { table: "spotify.song_likes", inserted: 1, updated: 0, deleted: 0, rows: [{ user_id: 65, song_id: 320 }], edits: [] },
    { table: "spotify.songs", inserted: 0, updated: 1, deleted: 0, rows: [], edits: [{ op: "update", id: 320, set: { like_count: 9 } }] },
    { table: "spotify.user_downloaded_songs", inserted: 0, updated: 0, deleted: 1, rows: [], edits: [{ op: "delete", id: 7 }] },
  ]);
  assert.deepEqual(bank.seed("aaa1111_2"), []);
});
