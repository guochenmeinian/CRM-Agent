/** HTTP API：路由、返回格式、SSE、后台批次。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../src/api/server.js";
import { RunStore } from "../src/store/runs.js";
import { MemoryDb } from "../src/store/db.js";
import { MemoryKV } from "../src/store/kv.js";
import { EnvPool } from "../src/sandbox/appworld/pool.js";
import { AppWorldTasks } from "../src/sandbox/appworld/tasks.js";
import { appworldData, FakeAgent, FakeAppWorld, makeConfig } from "./fakes.js";

let lastRuns: RunStore;
function app(script = [[["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }], ["tool", "execute", { code: "apis.supervisor.complete_task()" }]]]) {
  const data = appworldData();
  const config = makeConfig({ appworldData: data, main: { provider: "x", apiKey: "k", baseUrl: "http://fake-llm", model: "fake-model" } });
  const env = new FakeAppWorld();
  const agent = new FakeAgent(script as never);
  const db = new MemoryDb();
  lastRuns = new RunStore(db);
  return buildApp({ config, bank: new AppWorldTasks(data), pool: new EnvPool(["http://env:1", "http://127.0.0.1:9"], env.fetch),
    runs: lastRuns, runner: agent.runner, db, kv: new MemoryKV() });
}

const events = (body: string) => body.split("\n\n").filter((c) => c.startsWith("data: ") && c !== "data: [DONE]")
  .map((c) => JSON.parse(c.slice(6)));

test("health、models、tasks、环境服务状态", async () => {
  const a = app();
  const h = (await a.inject("/health")).json();
  assert.deepEqual([h.status, h.tasks, h.envs], ["ok", 4, 2]);
  const models = (await a.inject("/api/v1/models")).json();
  assert.equal(models.code, 0);
  assert.deepEqual(models.data.map((m: { id: string; default: boolean }) => [m.id, m.default]), [["fake-model", true]]);
  const dev = (await a.inject("/api/v1/tasks?split=dev")).json().data;
  assert.deepEqual(dev.tasks.map((t: { task_id: string }) => t.task_id), ["aaa1111_1", "aaa1111_2", "bbb2222_1"]);
  assert.equal((await a.inject("/api/v1/tasks?q=bbb2222")).json().data.tasks.length, 1);
  assert.equal((await a.inject("/api/v1/tasks?split=nope")).statusCode, 400);
  assert.equal((await a.inject("/api/v1/tasks/bbb2222_1")).json().data.difficulty, 3);
  assert.equal((await a.inject("/api/v1/tasks/nope")).statusCode, 404);
  assert.deepEqual((await a.inject("/api/v1/env/status")).json().data.map((s: { ok: boolean }) => s.ok), [true, false]);
  assert.equal((await a.inject("/api/v1/runs/nope")).json().detail, "run not found");
});

test("评测：SSE 跑一道题并保存记录", async () => {
  const a = app();
  const r = await a.inject({ method: "POST", url: "/api/v1/runs/stream", payload: { task_id: "aaa1111_1", tag: "t" } });
  assert.equal(r.headers["content-type"], "text/event-stream");
  assert.ok(r.body.trimEnd().endsWith("data: [DONE]"));
  const result = events(r.body).at(-1);
  assert.equal(result.type, "result");
  assert.equal(result.record.passed, true);
  assert.ok(!("transcript" in result.record));
  const runs = (await a.inject("/api/v1/runs?tag=t")).json().data;
  assert.equal(runs[0].run_id, result.record.run_id);
  assert.equal((await a.inject(`/api/v1/runs/${runs[0].run_id}`)).json().data.calls.length, 2);
});

test("网页开一批评测：后台跑完，报告带 TGC / SGC 和逐题结果", async () => {
  const a = app();
  const { tag } = (await a.inject({ method: "POST", url: "/api/v1/batches", payload: { split: "dev" } })).json().data;
  assert.match(tag, /^fake-model_dev_\d{8}$/);
  assert.equal((await a.inject({ method: "POST", url: "/api/v1/batches", payload: { split: "nope" } })).statusCode, 400);
  let b: any;
  for (let i = 0; i < 100; i++) {
    b = (await a.inject("/api/v1/batches")).json().data.batches.find((x: { tag: string }) => x.tag === tag);
    if (b?.status === "done") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(b.status, "done");
  assert.deepEqual([b.total, b.n, b.split], [3, 3, "dev"]);
  // 假 Agent 只有一段剧本：只有先跑的那道题通过；第二个服务连不上，分到它的题记成出错
  const passed = Object.values(b.tasks).filter((t: any) => t.passed).length;
  assert.equal(passed, 1);
  assert.equal(b.tgc, Math.round((1 / 3) * 10000) / 10000);
  assert.equal(b.sgc, 0);
  assert.deepEqual(Object.keys(b.by_difficulty), ["1", "2", "3"]);
  assert.deepEqual((await a.inject("/api/v1/batches")).json().data.splits, { train: 0, dev: 3, test_normal: 1, test_challenge: 0 });
});

test("删对话：一次删多段，只删网页上的对话，有一段不能删就都不删", async () => {
  const a = app();
  const save = (id: string, tag: string, extra = {}) => lastRuns.save({ run_id: id, task_id: "aaa1111_1", tag, instruction: "x", ...extra });
  const [r1, r2, r2b, ev] = ["a".repeat(32), "b".repeat(32), "c".repeat(32), "d".repeat(32)];
  await save(r1, "ui");
  await save(r2, "ui", { thread: r2 });
  await save(r2b, "ui", { thread: r2, parent: r2 });   // r2 的第二轮
  await save(ev, "base_dev");
  const del = (ids: string[]) => a.inject({ method: "POST", url: "/api/v1/threads/delete", payload: { ids } });
  assert.equal((await del([r1, ev])).statusCode, 400);              // 混了一条评测记录：一段都不删
  assert.ok(await lastRuns.get(r1));
  assert.deepEqual((await del([r1, r2b])).json().data, { deleted: 3 });   // 给第二轮也能删掉整段
  assert.deepEqual(await Promise.all([r1, r2, r2b].map((id) => lastRuns.get(id))), [null, null, null]);
  assert.ok(await lastRuns.get(ev));
  assert.equal((await a.inject({ method: "DELETE", url: `/api/v1/threads/${ev}` })).statusCode, 400);
});
