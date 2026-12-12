/** 官方 ReAct 的各个部件（agents/react.ts）、模型调用的细节（model.ts），以及用假模型驱动真实 pi Agent 的一轮。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractCode, outputMessage, promptMessages, proseOf, textToMessages } from "../src/agents/react.js";
import { modelStream, thinkingOff } from "../src/harness/model.js";
import { piRunner, type CallTool } from "../src/harness/loop.js";
import { fakeRegistry, MODEL } from "./fakes.js";

const BRIEF = { task_id: "t_1", instruction: "x", datetime: "2023-05-18T12:00:00",
  supervisor: { first_name: "Joyce", last_name: "Weav", email: "joyce@example.com", phone_number: "3155673041" } };

test("官方模板：按 USER / ASSISTANT 切成消息，示范题在前，最后一条是题目", () => {
  const msgs = promptMessages(BRIEF, "How many songs?");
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
  const r = await piRunner(reg)({ model: MODEL, messages: MSGS, callTool: recorder(codes), maxSteps: 3, timeoutMs: 5000 });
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
  const r = await piRunner(fakeRegistry(loop, seen))({ model: MODEL, messages: MSGS, callTool: recorder(codes), maxSteps: 3, timeoutMs: 5000 });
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
  const first = await piRunner(reg)({ model: MODEL, messages: MSGS, maxSteps: 1, timeoutMs: 5000, callTool: recorder([]) });
  const second = await piRunner(reg)({ model: MODEL, messages: [{ role: "user", content: "Task: again\n\n" }], history: first.messages,
    maxSteps: 1, timeoutMs: 5000, callTool: recorder([]) });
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
    model: MODEL, messages: MSGS, callTool: async () => ({ ok: true, text: "Marked the active task complete.", terminate: true }), maxSteps: 50, timeoutMs: 5000 });
  assert.equal(seen.length, 1);
  assert.equal(r.steps, 1);
  assert.equal(r.answer, "");
});
