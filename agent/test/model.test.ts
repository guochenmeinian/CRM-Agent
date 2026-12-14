/** 三个 agent 的部件（agents/*.ts）、模型调用的细节（model.ts），以及用假模型驱动真实 pi Agent 跑一段。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractCode, outputMessage, proseOf, textToMessages } from "../src/harness/agents/shared.js";
import { officialAct as reactAct, officialMessages } from "../src/harness/agents/official/index.js";
import { answerValue, changesBrief, changesSince, reactAct as dataAct, reactMessages, parseFinal, type Final } from "../src/harness/agents/react/index.js";
import { orchestratorAct, resultMessage, tasksOf } from "../src/harness/agents/orchestrator/index.js";
import { AGENT_NAMES, DEFAULT_AGENT } from "../src/harness/agents/index.js";
import { modelStream, thinkingOff } from "../src/harness/model.js";
import { piRunner, type CallTool } from "../src/harness/loop.js";
import { fakeRegistry, MODEL } from "./fakes.js";

const BRIEF = { task_id: "t_1", instruction: "x", datetime: "2023-05-18T12:00:00",
  supervisor: { first_name: "Joyce", last_name: "Weav", email: "joyce@example.com", phone_number: "3155673041" } };

test("官方模板：按 USER / ASSISTANT 切成消息，示范题在前，最后一条是题目", () => {
  const msgs = officialMessages(BRIEF, "How many songs?");
  assert.equal(msgs.length, 23);
  assert.deepEqual(msgs.slice(0, 3).map((m) => m.role), ["user", "assistant", "user"]);
  assert.ok(msgs[0].content.startsWith("I am your supervisor") && msgs[0].content.includes("My name is: Joyce Weav. My personal email is joyce@example.com"));
  assert.ok(msgs.some((m) => m.content.includes('"name": "simple_note"')));            // 应用说明填进去了
  assert.ok(msgs.at(-2)!.content.startsWith("**Key instructions**"));
  assert.equal(msgs.at(-1)!.content, "Using these APIs, now generate code to solve the actual task:\n\n"
    + "My name is: Joyce Weav. My personal email is joyce@example.com and phone number is 3155673041.\nTask: How many songs?\n\n");
  assert.ok(!msgs.some((m) => m.content.includes("{{")));
  assert.throws(() => textToMessages("hello\nUSER:\nx"), /no assigned role/);
});

test("取代码：只取第一个代码块，回复截到它为止；没闭合的块补上 ```；没有代码就是空", () => {
  const two = "Let me look.\n\n```python\nprint(1)\n```\nThen:\n```python\nprint(2)\n```";
  assert.deepEqual(extractCode(two), { code: "print(1)", content: "Let me look.\n\n```python\nprint(1)\n```" });
  assert.deepEqual(extractCode("ok\n```python\nx = 1\nprint(x)"), { code: "x = 1\nprint(x)", content: "ok\n```python\nx = 1\nprint(x)\n```" });
  assert.deepEqual(extractCode("Done."), { code: "", content: "Done." });
  assert.equal(outputMessage("23"), "Output:\n```\n23\n```\n\n");
  assert.equal(outputMessage("a\n"), "Output:\n```\na\n```\n\n");
  assert.equal(proseOf("Let me look.\n\n```python\nprint(1)\n```"), "Let me look.");
});

/** 记下执行了哪些代码 */
function recorder(codes: string[], out = (code: string) => `ran ${code}`): CallTool {
  return async (_name, args) => { codes.push(String(args.code)); return { ok: true, text: out(String(args.code)) }; };
}

const MSGS = [{ role: "user" as const, content: "intro\n\n" }, { role: "assistant" as const, content: "demo\n\n" },
  { role: "user" as const, content: "Task: go\n\n" }];

test("一步 = 模型写一个代码块 → 执行 → 输出作为下一条用户消息；没有 system prompt、不给工具", async () => {
  const seen: any[] = [];
  const codes: string[] = [];
  const reg = fakeRegistry(["First.\n```python\nx = 1\n```\nignored\n```python\nprint(9)\n```", "Now.\n```python\nprint(x)\n```", "No code here."], seen);
  const r = await piRunner(reg)({ model: MODEL, messages: MSGS, callTool: recorder(codes), act: reactAct(), maxSteps: 3, timeoutMs: 5000 });
  assert.equal(r.error, "");
  assert.deepEqual(codes, ["x = 1", "print(x)", ""]);              // 没有代码块也照样执行一次空代码（官方如此）
  assert.equal(r.steps, 3);
  assert.equal(seen[0].systemPrompt, "");
  assert.deepEqual(seen[0].tools, []);
  assert.deepEqual(seen[0].messages.map((m: any) => m.role), ["user", "assistant", "user"]);
  // 第二次调用看到：截断后的第一条回复（加两个换行）+ 执行输出
  const second = seen[1].messages.slice(3).map((m: any) => m.content[0].text);
  assert.deepEqual(second, ["First.\n```python\nx = 1\n```\n\n", "Output:\n```\nran x = 1\n```\n\n"]);
  // 记录里：题目、回复、执行结果（Output 消息当作执行结果展示）
  assert.deepEqual(r.transcript.map((t) => t.role), ["user", "assistant", "tool", "assistant", "tool", "assistant"]);
  assert.equal(r.transcript[2].text, "ran x = 1");
  assert.equal(r.prompt, "USER:\nintro\n\nASSISTANT:\ndemo\n\n");
  assert.equal(r.answer, "No code here.");
  assert.equal(r.messages.length, 2 + 6);
});

test("采样参数：temperature 0、seed 100、关思考；到 maxSteps 就停", async () => {
  const seen: any[] = [];
  const codes: string[] = [];
  const loop = Array.from({ length: 10 }, () => "```python\nprint(1)\n```");
  const r = await piRunner(fakeRegistry(loop, seen))({ model: MODEL, messages: MSGS, callTool: recorder(codes), act: reactAct(), maxSteps: 3, timeoutMs: 5000 });
  assert.equal(r.error, "");
  assert.deepEqual([seen.length, codes.length, r.steps], [3, 3, 3]);
  for (const s of seen) {
    assert.equal(s.options.temperature, 0);
    assert.equal(s.options.maxTokens, 16384);
    const payload = await s.options.onPayload({ model: "dashscope-intl/deepseek-v4.1-flash" });
    assert.deepEqual([payload.seed, payload.enable_thinking], [100, false]);
  }
  assert.deepEqual(thinkingOff("turing/gpt-5.4-mini"), { reasoning_effort: "none" });
});

test("多轮：接着上一轮的完整上下文说，这一轮只加一条题目", async () => {
  const seen: any[] = [];
  const reg = fakeRegistry(["```python\nprint(1)\n```", "```python\nprint(2)\n```"], seen);
  const first = await piRunner(reg)({ model: MODEL, messages: MSGS, maxSteps: 1, timeoutMs: 5000, callTool: recorder([]), act: reactAct() });
  const second = await piRunner(reg)({ model: MODEL, messages: [{ role: "user", content: "Task: again\n\n" }], history: first.messages,
    maxSteps: 1, timeoutMs: 5000, callTool: recorder([]), act: reactAct() });
  assert.equal(seen[1].messages.length, first.messages.length + 1);
  assert.equal(second.prompt, undefined);
  assert.deepEqual(second.transcript.map((t) => t.role), ["user", "assistant"]);
});

test("模型调用失败：出内容前报错最多试 3 次", async () => {
  const seen: any[] = [];
  const stream = modelStream(fakeRegistry(["fail", "fail", "ok"], seen).streamFn, () => 0);
  const m = { api: "openai-completions", provider: "main", id: "fake" };
  const ok = await stream(m, { tools: [] }, {}).result();
  assert.equal(seen.length, 3);
  assert.equal(ok.stopReason, "stop");

  const seen2: any[] = [];
  const bad = await modelStream(fakeRegistry(["fail", "fail", "fail", "ok"], seen2).streamFn, () => 0)(m, { tools: [] }, {}).result();
  assert.equal(seen2.length, 3);
  assert.equal(bad.stopReason, "error");
});

test("执行结果带 terminate（代码里交了卷）：执行完就结束，不再调模型", async () => {
  const seen: any[] = [];
  const r = await piRunner(fakeRegistry(["```python\napis.supervisor.complete_task()\n```", "should not be asked"], seen))({
    model: MODEL, messages: MSGS, callTool: async () => ({ ok: true, text: "Marked the active task complete.", terminate: true }), act: reactAct(), maxSteps: 50, timeoutMs: 5000 });
  assert.equal(seen.length, 1);
  assert.equal(r.steps, 1);
  assert.equal(r.answer, "```python\napis.supervisor.complete_task()\n```");     // 最后一条回复的原文，怎么解读由 agent 决定
});

test("变体注册表：official / react / react+reflect，默认 react+reflect", () => {
  assert.deepEqual(AGENT_NAMES, ["official", "react", "react+reflect"]);
  assert.equal(DEFAULT_AGENT, "react+reflect");
});

test("执行 agent 的提示词：官方模板只改了结束方式，示范题以 <output>/<message> 结尾", () => {
  const msgs = reactMessages(BRIEF, "How many songs?");
  const official = officialMessages(BRIEF, "How many songs?");
  assert.equal(msgs.length, official.length - 1);                    // 少了交卷后的 "Marked the active task complete."
  assert.ok(msgs.slice(0, 19).every((m, i) => m.content === official[i].content));   // 前面的说明和示范一字不差
  assert.ok(msgs[19].content.includes("<output>23</output>") && !msgs.some((m) => m.content.includes("complete_task")));
  assert.equal(msgs.at(-1)!.content, official.at(-1)!.content);
});

test("答复解析：<output> 交给判分，<message> 给人看；没写标签整段当 message", () => {
  assert.deepEqual(parseFinal("Done.\n<output>7909.0</output>\n<message>Your balance is $7,909.</message>"),
    { output: "7909.0", message: "Your balance is $7,909." });
  assert.deepEqual(parseFinal("<output></output><message>Liked it.</message>"), { output: "", message: "Liked it." });
  assert.deepEqual(parseFinal("All done."), { output: "", message: "All done." });
  // 等同于 complete_task(answer=...) 的参数：空 = None，JSON 能解析就按 JSON，否则原样字符串
  assert.deepEqual([answerValue(""), answerValue("7909.0"), answerValue("\"EDM\""), answerValue("EDM"), answerValue("a, b")],
    [null, 7909, "EDM", "EDM", "a, b"]);
});

const TX = { model: "venmo.Transaction", counts: { added: 0, updated: 1, removed: 0 }, added: [], removed: [],
  updated: [{ id: 1147, fields: ["description"], before: { description: "Gas" }, after: { description: "[deleted]" } }] };

test("反思看的改动：只算这件事开始以后的；摘要每张表一行", () => {
  const note = { model: "simple_note.Note", counts: { added: 1, updated: 0, removed: 0 }, added: [{ id: 3084, title: "probe" }], updated: [], removed: [] };
  assert.deepEqual(changesSince([TX], [TX, note]), [note]);           // 前一轮改的那笔不算
  const again = { ...TX, updated: [{ ...TX.updated[0], after: { description: "x" } }] };
  assert.equal(changesSince([TX], [again])[0].counts.updated, 1);     // 同一行又改了一次，算
  // 前一轮新增的待办这一轮改了截止日期：两边都是"新增"，要比内容才看得出来
  const task = (due: string) => ({ model: "todoist.Task", counts: { added: 1, updated: 0, removed: 0 }, updated: [], removed: [],
    added: [{ id: 6335, title: "开始投简历", due_date: due }] });
  const moved = changesSince([task("2023-05-20 00:00:00")], [task("2023-05-21 00:00:00")]);
  assert.deepEqual(moved[0].updated, [{ id: 6335, fields: ["due_date"], before: { due_date: "2023-05-20 00:00:00" }, after: { due_date: "2023-05-21 00:00:00" } }]);
  assert.equal(changesBrief(moved), "- todoist.Task: 1 updated; ids 6335 (due_date)");
  assert.deepEqual(changesSince([task("2023-05-20 00:00:00")], [task("2023-05-20 00:00:00")]), []);
  assert.equal(changesBrief([TX, note]), "- venmo.Transaction: 1 updated; ids 1147 (description)\n- simple_note.Note: 1 added; ids 3084");
  assert.equal(changesBrief([]), "No data has been changed.");
});

test("执行 agent：有代码就执行；第一次答复先反思（带上改动），再答一次才结束", async () => {
  const seen: any[] = [];
  const codes: string[] = [];
  let final: Final | null = null;
  const reg = fakeRegistry(["```python\nprint(apis.venmo.show_venmo_balance())\n```",
    "<output>7909.0</output><message>$7,909</message>", "<output>7909</output><message>Your balance is $7,909.</message>", "never"], seen);
  const r = await piRunner(reg)({ model: MODEL, messages: MSGS, callTool: recorder(codes), maxSteps: 50, timeoutMs: 5000,
    act: dataAct({ instruction: "How much is in my venmo?", changes: async () => [TX], onFinal: (f) => { final = f; } }) });
  assert.deepEqual(codes, ["print(apis.venmo.show_venmo_balance())"]);
  assert.equal(seen.length, 3);
  const reflect = seen[2].messages.at(-1).content[0].text;
  assert.ok(reflect.startsWith("Before you finish") && reflect.includes("Task: How much is in my venmo?") && reflect.includes("ids 1147"));
  assert.deepEqual(final, { output: "7909", message: "Your balance is $7,909." });
  assert.equal(r.steps, 3);

  // 没写过代码（比如一上来就说做不到）：不反思，直接结束
  let f2: Final | null = null;
  const r2 = await piRunner(fakeRegistry(["<output></output><message>No API can delete transactions.</message>"]))({ model: MODEL, messages: MSGS,
    callTool: recorder([]), maxSteps: 50, timeoutMs: 5000, act: dataAct({ instruction: "x", changes: async () => [], onFinal: (f) => { f2 = f; } }) });
  assert.deepEqual([r2.steps, f2!.message], [1, "No API can delete transactions."]);
});

test("调度 agent：<task> 依次交给执行 agent，结果包成 <result> 接着说；没有 <task> 就是给用户的回复", async () => {
  assert.deepEqual(tasksOf("ok\n<task>Check my venmo balance.</task>\n<task> Text Kristin. </task>"), ["Check my venmo balance.", "Text Kristin."]);
  const seen: any[] = [];
  const ran: string[] = [];
  const reg = fakeRegistry(["<task>Check my venmo balance.</task><task>Count my playlists.</task>", "余额 $7,909，歌单 23 个。", "never"], seen);
  const act = orchestratorAct(async (instruction) => {
    ran.push(instruction);
    return { instruction, output: String(ran.length), message: `done ${ran.length}`, steps: 2, error: "" };
  });
  const r = await piRunner(reg)({ model: MODEL, systemPrompt: "You are an assistant.", messages: [{ role: "user", content: "查余额和歌单" }],
    callTool: recorder([]), act, maxSteps: 8, timeoutMs: 5000 });
  assert.deepEqual(ran, ["Check my venmo balance.", "Count my playlists."]);
  assert.equal(seen[0].systemPrompt, "You are an assistant.");
  assert.equal(seen[1].messages.at(-1).content[0].text, resultMessage([
    { instruction: "", output: "1", message: "done 1", steps: 2, error: "" }, { instruction: "", output: "2", message: "done 2", steps: 2, error: "" }]));
  assert.equal(r.answer, "余额 $7,909，歌单 23 个。");
  assert.deepEqual(r.transcript.map((t) => t.role), ["user", "assistant", "tool", "assistant"]);   // <result> 当作工具结果展示
  assert.ok(r.prompt!.startsWith("SYSTEM:\nYou are an assistant."));
});
