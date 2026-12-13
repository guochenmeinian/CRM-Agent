/**
 * 自检：能不能连上配置的模型，模型会不会按 ReAct 的格式写 ```python 代码块。用法：npm run doctor [模型 id]
 */
import { loadConfig, loadDotenv } from "./config.js";
import { piRunner } from "./harness/loop.js";
import { ModelRegistry, resolveModel } from "./models.js";
import { officialAct } from "./harness/agents/official/index.js";

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const model = resolveModel(config, process.argv[2] ?? "");
  if (!model) {
    console.log("[FAIL] 没有可用模型：在 .env 里填 LLM_* 或 DEEPSEEK_API_KEY");
    process.exit(1);
  }
  let code = "";
  const r = await piRunner(new ModelRegistry())({
    model, maxSteps: 1, timeoutMs: 60_000,
    messages: [{ role: "user", content: "Write Python code that prints the current UTC time, in a ```python code block.\n\n" }],
    callTool: async (_n, args) => { code = String(args.code ?? ""); return { ok: true, text: new Date().toISOString(), terminate: true }; },
    act: officialAct(),
  });
  const ok = !r.error && !!code;
  console.log(`[${ok ? "PASS" : "FAIL"}] ${model.id}${r.error ? `: ${r.error}` : ""}`
    + (code ? `  code=${JSON.stringify(code.slice(0, 80))}` : "") + (r.usage.length ? `  usage=${JSON.stringify(r.usage)}` : ""));
  process.exit(ok ? 0 : 1);
}

main();
