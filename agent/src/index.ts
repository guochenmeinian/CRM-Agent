import Fastify from "fastify";
import { join } from "node:path";
import { loadConfig, loadDotenv } from "./config.js";
import { ModelRegistry, resolveModel } from "./models.js";
import { initTracing } from "./obs/trace.js";
import { piRunner } from "./harness/loop.js";
import { actions, invoke, prompt, tasks, tools } from "./crm.js";

loadDotenv();
const config = loadConfig();
initTracing(config.langfuse);
const model = resolveModel(config);
const run = piRunner(new ModelRegistry());
const dir = join(config.dataDir, "crm");
const source = process.env.CRM_SOURCE || "demo";
if (!["demo", "b2b"].includes(source)) throw new Error("Invalid CRM_SOURCE");
const path = join(dir, source + ".sqlite");
const sets = {
  single: tasks(dir, "single"),
  interactive: tasks(dir, "interactive"),
};
const app = Fastify({ bodyLimit: 64000 });
app.get("/health", async () => ({ ok: true }));
app.get("/api/info", async () => ({
  source,
  model: model?.id,
  schema: await invoke(path, "inspect_schema", ""),
  single: sets.single.length,
  interactive: sets.interactive.length,
}));
app.get<{ Querystring: { split?: string; offset?: string } }>(
  "/api/tasks",
  async ({ query }) => {
    const set = query.split === "interactive" ? sets.interactive : sets.single;
    const offset = Math.max(0, Number(query.offset) || 0);
    return set.slice(offset, offset + 10);
  },
);
app.post<{ Body: { tool: string; input: string } }>(
  "/api/tool",
  async ({ body }, res) => {
    if (
      !tools.includes(body?.tool) ||
      typeof body.input !== "string" ||
      body.input.length > 8000
    )
      return res.code(400).send({ error: "无效请求" });
    return invoke(path, body.tool, body.input);
  },
);
type Message = { role: "assistant" | "user"; content: string };
app.post<{ Body: { messages: Message[] } }>(
  "/api/chat",
  async ({ body }, res) => {
    if (!model) return res.code(503).send({ error: "请配置模型并重启服务" });
    const messages = body?.messages;
    if (
      !Array.isArray(messages) ||
      messages.length > 15 ||
      messages.length % 2 !== 1 ||
      messages.some(
        (m, i) =>
          m?.role !== (i % 2 ? "assistant" : "user") ||
          typeof m.content !== "string",
      )
    )
      return res.code(400).send({ error: "对话格式错误" });
    let answer = "";
    const calls: string[] = [];
    const result = await run({
      model,
      messages,
      systemPrompt: prompt,
      maxSteps: config.maxSteps,
      timeoutMs: config.timeoutMs,
      act: actions((text) => {
        answer = text;
      }),
      async callTool(name, args) {
        calls.push(name);
        try {
          const data = await invoke(path, name, String(args.input));
          const text = JSON.stringify(data);
          if (text.length > 16000)
            return {
              ok: false,
              text: "Too large. Select fewer columns or rows.",
            };
          return { ok: !(data as { error?: string }).error, text };
        } catch {
          return { ok: false, text: "Query failed or timed out." };
        }
      },
    });
    if (result.error || !answer)
      return res
        .code(502)
        .send({
          error: result.error ? "模型调用失败或超时" : "达到步数上限",
          calls,
        });
    return { answer, calls, steps: result.steps, usage: result.usage };
  },
);
console.log(await app.listen({ host: config.host, port: config.port }));
