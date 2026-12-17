/** plan 变体：说明的解析；规划 → 只读子任务并行 → 结果表交给最后一个子 agent → 代交判分；代码执行排队；说明写不出来退回 react。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSpec, renderBoard } from "../src/harness/agents/plan/index.js";
import { runTask } from "../src/harness/run.js";
import { EnvPool } from "../src/sandbox/appworld/pool.js";
import { AppWorldTasks } from "../src/sandbox/appworld/tasks.js";
import { appworldData, FakeAgent, FakeAppWorld, makeConfig, MODEL } from "./fakes.js";

const DATA = appworldData();
const bank = new AppWorldTasks(DATA);
const config = makeConfig({ appworldData: DATA });
const final = (output: string, message: string): ["answer", string] => ["answer", `<output>${output}</output>\n<message>${message}</message>`];

const SPEC = {
  goal: "Like every song by artists I follow",
  sources: [{ app: "spotify", what: "followed artists" }, { app: "spotify", what: "songs of those artists" }],
  ambiguities: ["only artists I follow, not ones I liked"],
  subtasks: [
    { id: "q1", kind: "read", do: "list the ids of artists I follow" },
    { id: "q2", kind: "read", do: "list the ids of songs I already liked" },
    { id: "final", kind: "final", do: "like each song of the q1 artists that is not in q2" },
  ],
  answer: null,
};
const planReply = (spec: unknown) => ["answer", `Here is the plan.\n\`\`\`json\n${JSON.stringify(spec)}\n\`\`\``] as ["answer", string];

test("说明：取 ```json 块；只能有一个 final 且在最后；只读子任务最多 3 个；answer 空就是 null", () => {
  const ok = parseSpec(planReply(SPEC)[1]);
  assert.ok("spec" in ok);
  assert.deepEqual(ok.spec.subtasks.map((s) => s.id), ["q1", "q2", "final"]);
  assert.equal(ok.spec.answer, null);
  const bad = (spec: unknown) => { const r = parseSpec(JSON.stringify(spec)); return "error" in r ? r.error : ""; };
  assert.match(bad({ ...SPEC, subtasks: SPEC.subtasks.slice(0, 2) }), /exactly one "final"/);
  assert.match(bad({ ...SPEC, subtasks: [SPEC.subtasks[2], SPEC.subtasks[0]] }), /must be last/);
  assert.match(bad({ ...SPEC, subtasks: [...Array(4)].map((_, i) => ({ id: `q${i + 1}`, kind: "read", do: "x" })).concat([SPEC.subtasks[2]]) }), /At most 3/);
  assert.match(bad({ ...SPEC, subtasks: [{ ...SPEC.subtasks[0], kind: "write" }, SPEC.subtasks[2]] }), /"kind"/);
  // needs 只能指向排在前面的只读子任务
  assert.match(bad({ ...SPEC, subtasks: [{ ...SPEC.subtasks[0], needs: ["q2"] }, SPEC.subtasks[1], SPEC.subtasks[2]] }), /"needs" may only list/);
  assert.match(bad({ ...SPEC, subtasks: [SPEC.subtasks[0], { ...SPEC.subtasks[1], needs: ["final"] }, SPEC.subtasks[2]] }), /"needs" may only list/);
  const dep = parseSpec(JSON.stringify({ ...SPEC, subtasks: [SPEC.subtasks[0], { ...SPEC.subtasks[1], needs: ["q1", "q1"] }, SPEC.subtasks[2]] }));
  assert.deepEqual("spec" in dep && dep.spec.subtasks.map((x) => x.needs), [[], ["q1"], []]);
  const broken = parseSpec("not json at all {");
  assert.match("error" in broken ? broken.error : "", /not valid JSON/);
  const withAnswer = parseSpec(JSON.stringify({ ...SPEC, answer: "a number" }));
  assert.equal("spec" in withAnswer && withAnswer.spec.answer, "a number");
  assert.equal(renderBoard([{ id: "q1", do: "find", output: "[1]", error: "" }, { id: "q2", do: "find", output: "", error: "timeout" }]),
    "- q1 (find):\n  [1]\n- q2 (find):\n  not found: timeout");
});

test("plan：规划 → q1、q2 并行只读 → 结果表交给 final → <output> 代交判分；代码执行不重叠", async () => {
  const env = new FakeAppWorld();
  let inflight = 0, most = 0;
  const fetch: typeof env.fetch = async (url, init) => {
    if (!String(url).endsWith("/execute")) return env.fetch(url, init);
    inflight += 1; most = Math.max(most, inflight);
    await new Promise((r) => setTimeout(r, 5));
    try { return await env.fetch(url, init); } finally { inflight -= 1; }
  };
  const agent = new FakeAgent([
    [planReply(SPEC)],                                                                        // 规划
    [["tool", "execute", { code: "q1_artists = [7]" }], final("[7]", "1 artist")],            // q1
    [["tool", "execute", { code: "q2_liked = [3]" }], final("{\"liked\": [3]}", "1 liked")],  // q2
    [["answer", "I will check the API docs first."], ["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }], final("", "Liked 1 song.")],   // final：先说一句没带代码的话，被提醒后接着做
  ]);
  const rec = await runTask({ config, pool: new EnvPool(["http://env:1"], fetch), runner: agent.runner }, bank.get("aaa1111_2")!, MODEL, { agent: "plan" });
  assert.equal(rec.error, "");
  assert.deepEqual([rec.agent, rec.passed, rec.message, env.submits], ["plan", true, "Liked 1 song.", [null]]);
  assert.equal(most, 1);                                                    // 两个子 agent 同时跑，执行还是一段一段来

  const [planner, q1, q2, last] = agent.seen;
  assert.ok(planner.prompt.includes("Task: instruction of aaa1111_2") && planner.preamble.includes("\"subtasks\""));
  assert.ok(q1.prompt.includes("Your part (q1), and only this part: list the ids of artists I follow") && q1.prompt.includes("\"q1_\""));
  assert.ok(q2.prompt.includes("Your part (q2)") && !q2.prompt.includes("Your part (q1)"));
  assert.ok(!q1.prompt.includes("Expected answer") && !q2.prompt.includes("Other agents already found"));   // 只读子任务不看答案行；没有 needs 就没有上游结果
  // 最后一个子 agent：原题 + 说明 + 结果表，看不到 q1、q2 写的代码
  assert.ok(last.prompt.includes("instruction of aaa1111_2") && last.prompt.includes("Watch out:\n- only artists I follow"));
  assert.ok(last.prompt.includes("- q1 (list the ids of artists I follow):\n  [7]") && last.prompt.includes("{\"liked\": [3]}"));
  assert.ok(!last.prompt.includes("q1_artists"));

  assert.equal(rec.plans.length, 1);
  assert.deepEqual(rec.plans[0].board.map((r: { id: string; output: string }) => [r.id, r.output]), [["q1", "[7]"], ["q2", "{\"liked\": [3]}"]]);
  assert.deepEqual([...new Set(rec.transcript.map((t: { agent: string; sub?: string }) => `${t.agent}${t.sub ? `:${t.sub}` : ""}`))],
    ["planner", "sub:q1", "sub:q2", "sub:final"]);
  assert.equal(rec.steps, 8);                                              // 规划 1 + q1 2 + q2 2 + final 3
  assert.ok(rec.transcript.some((t: { text?: string }) => t.text?.startsWith("Your reply has no code block")));
});

test("plan：说明两次都不合格就退回成一个 react agent 做原题；子任务出错写进结果表", async () => {
  const env = new FakeAppWorld();
  const agent = new FakeAgent([
    [["answer", "I think we should like songs."], ["answer", "{\"goal\": \"x\"}"]],         // 两次都不合格
    [["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }], final("", "Liked.")],
  ]);
  const rec = await runTask({ config, pool: new EnvPool(["http://env:1"], env.fetch), runner: agent.runner }, bank.get("aaa1111_2")!, MODEL, { agent: "plan" });
  assert.ok(rec.passed);
  assert.equal(agent.seen.length, 2);                                       // 规划（重写一次）+ 一个 react agent
  assert.ok(agent.seen[1].prompt.endsWith("Task: instruction of aaa1111_2\n\n"));   // 原题原样
  assert.equal(rec.plans[0].spec, null);

  const env2 = new FakeAppWorld();
  const one = { ...SPEC, subtasks: [SPEC.subtasks[0], SPEC.subtasks[2]] };
  const agent2 = new FakeAgent([
    [planReply(one)],
    [["fail", "model timeout"]],                                                              // q1 出错
    [["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }], final("", "Liked.")],
  ]);
  const rec2 = await runTask({ config, pool: new EnvPool(["http://env:1"], env2.fetch), runner: agent2.runner }, bank.get("aaa1111_2")!, MODEL, { agent: "plan" });
  assert.ok(rec2.passed);
  assert.deepEqual(rec2.plans[0].board, [{ id: "q1", do: "list the ids of artists I follow", output: "", error: "model timeout" }]);
  assert.ok(agent2.seen[2].prompt.includes("not found: model timeout"));
});

test("plan：needs —— q1、q3 同时开始，q2 等 q1 跑完、拿到 q1 的结果再跑，最后一个子 agent 看到三行", async () => {
  const env = new FakeAppWorld();
  const spec = { ...SPEC, subtasks: [
    { id: "q1", kind: "read", do: "find my roommates" },
    { id: "q2", kind: "read", needs: ["q1"], do: "list transactions with the q1 roommates" },
    { id: "q3", kind: "read", do: "find my venmo login" },
    { id: "final", kind: "final", do: "like the q2 transactions" },
  ] };
  const order: string[] = [];
  const agent = new FakeAgent([
    [planReply(spec)],
    [final("[\"kri@x.com\"]", "1 roommate")],      // 先开始的两个：q1、q3（按调用先后取剧本）
    [final("{\"token\": \"t\"}", "logged in")],
    [final("[812]", "1 transaction")],              // q2：q1 跑完后才调
    [["tool", "execute", { code: "apis.spotify.like_song(song_id=1)" }], final("", "Liked.")],
  ]);
  const runner: typeof agent.runner = async (req) => { order.push(String(req.name)); return agent.runner(req); };
  const rec = await runTask({ config, pool: new EnvPool(["http://env:1"], env.fetch), runner }, bank.get("aaa1111_2")!, MODEL, { agent: "plan" });
  assert.ok(rec.passed);
  assert.deepEqual(order, ["planner", "sub q1", "sub q3", "sub q2", "sub final"]);
  const q2 = agent.seen[3].prompt;
  assert.ok(q2.includes("Your part (q2)") && q2.includes("Other agents already found") && q2.includes("- q1 (find my roommates):\n  [\"kri@x.com\"]"));
  assert.ok(!q2.includes("- q3 ("));                                       // 只给它要的那一行
  assert.deepEqual(rec.plans[0].board.map((r: { id: string }) => r.id), ["q1", "q2", "q3"]);
  assert.ok(agent.seen[4].prompt.includes("- q2 (list transactions with the q1 roommates):\n  [812]"));
});
