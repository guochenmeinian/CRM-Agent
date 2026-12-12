/** 上下文（context.ts）：工具结果压紧 + 预算、较早步骤的输出按块折叠、说明提示词；在 pi Agent 里的效果。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { piRunner, type CallTool } from "../src/harness/loop.js";
import { compactHistory, KEEP_STEPS, notesPrompt, prune, TOOL_BUDGET, toolView } from "../src/harness/context.js";
import { fakeRegistry, MODEL } from "./fakes.js";

/** 一个很长的列表：19 项，每项 76 个字段，大半是空值 */
function driveFiles(n = 19) {
  const files = Array.from({ length: n }, (_, i) => {
    const f: Record<string, unknown> = { id: `01JBQM3K8TGHZX9RNVQM5Y2P${String(i).padStart(2, "0")}`, name: `File ${i}.pdf`,
      mimeType: "application/pdf", owners: [{ displayName: "Sarah Johnson", emailAddress: "sarah@company.com" }],
      properties: { edition: "2024" }, capabilities: { canEdit: true, canComment: true, canShare: true, canDownload: true },
      webViewLink: `https://drive.google.com/file/d/${i}/view`, description: "Quarterly planning notes. ".repeat(40) };
    for (let k = 0; k < 66; k++) f[`emptyField${k}`] = k % 3 === 0 ? null : k % 3 === 1 ? "" : [];
    f.exportLinks = {};
    return f;
  });
  return JSON.stringify({ files }, null, 2);
}

test("prune：删 null / 空串 / 空数组 / 空对象，保留 0 和 false", () => {
  assert.deepEqual(prune({ a: null, b: "", c: [], d: {}, e: 0, f: false, g: { h: null, i: 1 }, j: [null, 2] }),
    { e: 0, f: false, g: { i: 1 }, j: [2] });
});

test("toolView：小结果去缩进去空字段，放得下就给全量", () => {
  assert.equal(toolView({ ok: true, text: '{\n  "id": 1,\n  "note": null\n}' }), '{"id":1}');
  const view = JSON.parse(toolView({ ok: true, text: driveFiles(2) }));
  assert.equal(view.files[1].owners[0].displayName, "Sarah Johnson");   // 两个文件放得下：嵌套字段都在
  assert.ok(!("emptyField0" in view.files[0]) && !view._note);
});

test("toolView：列表太长时一项不少，每项缩成摘要字段", () => {
  const raw = driveFiles();
  assert.ok(raw.length > 40_000);
  const view = toolView({ ok: true, text: raw });
  assert.ok(view.length <= TOOL_BUDGET, `${view.length}`);
  const parsed = JSON.parse(view);
  assert.equal(parsed.files.length, 19);
  assert.deepEqual(Object.keys(parsed.files[0]), ["id", "name", "mimeType"]);   // 嵌套对象、长描述、链接去掉
  assert.match(parsed._note, /^all 19 items in files are listed with summary fields only/);
});

test("toolView：摘要也放不下才按条截断，并说明共几条", () => {
  const parsed = JSON.parse(toolView({ ok: true, text: driveFiles(200) }));
  assert.ok(parsed.files.length > 1 && parsed.files.length < 200);
  assert.match(parsed._truncated, new RegExp(`^showing ${parsed.files.length} of 200 items in files`));
});

test("toolView：出错加 ERROR 前缀；不是 JSON 的长文本直接截断并注明总长", () => {
  assert.equal(toolView({ ok: false, text: '{"detail": "not found"}' }), 'ERROR: {"detail":"not found"}');
  const v = toolView({ ok: true, text: "x".repeat(20_000) }, 100);
  assert.equal(v, `${"x".repeat(100)}… [truncated: 20000 chars total]`);
});

// ------------------------------------------------------------------ 上下文折叠
const big = (name: string) => ({ role: "toolResult", toolName: name, content: [{ type: "text", text: "y".repeat(5000) }] });
const user = (t: string) => ({ role: "user", content: t });
const asst = (t: string) => ({ role: "assistant", content: [{ type: "text", text: t }] });

const step = (i: number) => [asst(`a${i}`), big(`r${i}`)];
const steps = (n: number) => [user("task"), ...Array.from({ length: n }, (_, i) => step(i + 1)).flat()];
const text = (m: { content?: unknown }) => (m.content as Array<{ text: string }>)[0].text;

test("compactHistory：不到 2×KEEP 步原样返回；满了按块折叠最早的 KEEP 步，入参不变", () => {
  const fifteen = steps(KEEP_STEPS * 2 - 1);
  assert.equal(compactHistory(fifteen), fifteen);
  const sixteen = steps(KEEP_STEPS * 2);
  const out = compactHistory(sixteen);
  const results = out.filter((m) => m.role === "toolResult");
  assert.equal(results.filter((m) => text(m).startsWith("[elided: output of an earlier step (5000 chars)")).length, KEEP_STEPS);
  assert.equal(text(results[KEEP_STEPS]).length, 5000);          // 第 9 步起保留
  assert.equal(text(sixteen[2]).length, 5000);                  // 没改入参
});

test("compactHistory：边界没动的那几步，折叠后的前缀完全一样（前缀缓存还能命中）", () => {
  const a = compactHistory(steps(KEEP_STEPS * 2)), b = compactHistory(steps(KEEP_STEPS * 2 + 5));
  assert.deepEqual(b.slice(0, a.length), a);
});

test("compactHistory：短输出不折", () => {
  const msgs = [user("task"), ...Array.from({ length: KEEP_STEPS * 2 }, () => ({ role: "toolResult", content: [{ type: "text", text: "ok" }] }))];
  assert.deepEqual(compactHistory(msgs), msgs);
});

test("notesPrompt：说明输出会被截断、旧输出会被折叠", () => {
  assert.ok(notesPrompt().startsWith("# Output"));
  assert.ok(notesPrompt().includes("replaced by a short placeholder"));
});

// ------------------------------------------------------------------ 在 pi Agent 里
const TOOLS = [{ name: "list_files", description: "list", parameters: { type: "object", properties: {} } }];
const listFiles: CallTool = async () => ({ ok: true, text: driveFiles() });

test("pi 循环：模型看到压紧并截断的结果，system prompt 后面接说明；存下来的上下文也是压紧后的", async () => {
  const seen: any[] = [];
  const r = await piRunner(fakeRegistry([[{ name: "list_files", arguments: {} }], "done"], seen))({
    model: MODEL, systemPrompt: "SYS", prompt: "有哪些文件", tools: TOOLS, callTool: listFiles,
    maxSteps: 50, timeoutMs: 5000 });
  const system = seen[1].systemPrompt as string;
  const toolText = seen[1].messages.find((m: { role: string }) => m.role === "toolResult").content[0].text as string;
  assert.ok(system.startsWith("SYS\n\n\n# Output"));
  assert.ok(toolText.length <= TOOL_BUDGET && JSON.parse(toolText).files.length === 19);
  assert.equal(r.transcript.find((t) => t.role === "tool")?.text, toolText);
});
