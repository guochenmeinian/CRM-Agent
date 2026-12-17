import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
let count = 0;
const mock = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { messages } = JSON.parse(body);
  const content =
    count++ === 0
      ? { tool: "search_docs", input: "断连" }
      : {
          answer: JSON.stringify(messages).includes("V17") ? "C101" : "missing",
        };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const delta of [
    { role: "assistant", content: JSON.stringify(content) },
    {},
  ]) {
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-1",
          created: 1,
          object: "chat.completion.chunk",
          model: "gpt-test",
          choices: [
            { index: 0, delta, finish_reason: delta.role ? null : "stop" },
          ],
        }) +
        "\n\n",
    );
  }
  res.end("data: [DONE]\n\n");
});
mock.listen(0, "127.0.0.1");
await once(mock, "listening");
const child = spawn(process.execPath, ["dist/index.js"], {
  env: {
    PATH: process.env.PATH,
    PORT: "0",
    HOST: "127.0.0.1",
    CRM_SOURCE: "demo",
    LLM_API_KEY: "local-test",
    LLM_MODEL: "gpt-test",
    DEFAULT_CHAT_MODEL: "gpt-test",
    LANGFUSE_HOST: "",
    LLM_BASE_URL: "http://127.0.0.1:" + mock.address().port + "/v1",
  },
  stdio: ["ignore", "pipe", "inherit"],
});
try {
  const lines = createInterface({ input: child.stdout });
  const [url] = await once(lines, "line", {
    signal: AbortSignal.timeout(6000),
  });
  const info = await (await fetch(url + "/api/info")).json();
  console.log(info.source, info.single, info.interactive);
  assert.ok(info.schema.Case);
  const response = await fetch(url + "/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: "查一下断连记录" }],
    }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  console.log(result);
  assert.equal(result.answer, "C101");
  assert.equal(count, 2);
} finally {
  child.kill();
  mock.closeAllConnections();
  mock.close();
}
