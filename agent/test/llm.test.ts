import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { openaiChat } from "../src/llm.js";
import type { ModelOption } from "../src/models.js";

test("streaming: text in pieces, tool calls and usage assembled, a cut stream is retried from the start", async (t) => {
  const line = (delta: unknown, extra = {}) => `data: ${JSON.stringify({ choices: [{ delta, ...extra }] })}\n\n`;
  const call = (args: string, id?: string) => ({ tool_calls: [{ index: 0, ...(id && { id }), function: { ...(id && { name: "get_issues" }), arguments: args } }] });
  const bodies: any[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    bodies.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(line({ content: "你" }));
    if (bodies.length === 1) return res.end(); // no finish_reason: cut off
    await new Promise((r) => setTimeout(r, 90));
    const rest = Buffer.from(line({ content: "好" }) + line(call('{"a":', "c1")) + line(call("1}")) + line({}, { finish_reason: "tool_calls" })
      + `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 4 } })}\n\ndata: [DONE]\n\n`);
    const cut = rest.indexOf(Buffer.from("好")) + 1; // inside a multi-byte character
    res.write(rest.subarray(0, cut));
    await new Promise((r) => setTimeout(r, 20));
    res.end(rest.subarray(cut));
  }).listen(0);
  t.after(() => server.close());
  const model = { id: "m", provider: "p", price: null, apiKey: "k", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } as unknown as ModelOption;
  const seen: [string, boolean][] = [];
  const r = await openaiChat({ model, messages: [], onText: (d, first) => seen.push([d, first]) });
  assert.equal(r.content, "你好");
  assert.deepEqual(r.toolCalls, [{ id: "c1", type: "function", function: { name: "get_issues", arguments: '{"a":1}' } }]);
  assert.deepEqual([r.usage.prompt, r.usage.output], [9, 4]);
  assert.deepEqual(seen, [["你", true], ["你", true], ["好", false]]);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].stream, true);
});
