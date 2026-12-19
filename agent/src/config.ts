/**
 * 配置：全部来自环境变量（compose 注入仓库根目录的 .env；本地运行时先读 ../.env）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const AGENT_ROOT = resolve(HERE, "..");
export const REPO_ROOT = resolve(HERE, "..", "..");

export function loadDotenv(paths = [resolve(REPO_ROOT, "agent", ".env"), resolve(REPO_ROOT, ".env")]): void {
  for (const p of paths) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf-8").split("\n")) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/\s+#.*$/, "").replace(/^(['"])(.*)\1$/, "$2");
    }
  }
}

const str = (name: string, fallback = ""): string => process.env[name] ?? fallback;
function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function key(name: string): string {
  const v = str(name).trim();
  if (v.toLowerCase().includes("xxxx") || ["sk-", "your-key", "changeme"].includes(v)) {
    delete process.env[name];
    return "";
  }
  return v;
}

export interface Config {
  port: number;
  host: string;
  corsOrigins: string[];
  dataDir: string;
  crmDir: string;
  evalConcurrency: number;
  main: { provider: string; apiKey: string; baseUrl: string; model: string } | null;
  relay: { apiKey: string; baseUrl: string; models: string[] } | null;
  defaultChatModel: string;
  modelPrices: Record<string, [number, number, number]>;
  timeoutMs: number;
  databaseUrl: string;
  langfuse: { host: string; publicKey: string; secretKey: string } | null;
  langfuseUi: string;
}

function prices(raw: string): Config["modelPrices"] {
  try {
    const obj = JSON.parse(raw || "{}") as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(obj)
        .filter(([, v]) => Array.isArray(v) && v.length === 3)
        .map(([k, v]) => [k, (v as unknown[]).map(Number) as [number, number, number]]),
    );
  } catch {
    return {};
  }
}

export function loadConfig(): Config {
  const llmKey = key("LLM_API_KEY");
  const dsKey = key("DEEPSEEK_API_KEY");
  const relayKey = key("RELAY_API_KEY");
  const main = llmKey
    ? {
        provider: str("LLM_PROVIDER") || "openai-compatible",
        apiKey: llmKey,
        baseUrl: str("LLM_BASE_URL"),
        model: str("LLM_MODEL") || str("DEEPSEEK_MODEL", "deepseek-chat"),
      }
    : dsKey
      ? {
          provider: "deepseek",
          apiKey: dsKey,
          baseUrl: str("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
          model: str("DEEPSEEK_MODEL", "deepseek-chat"),
        }
      : null;
  const dataDir = str("OA_DATA_DIR") || resolve(REPO_ROOT, "data");
  return {
    port: num("PORT", 8000),
    host: str("HOST", "0.0.0.0"),
    corsOrigins: str("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    dataDir,
    crmDir: str("CRM_DATA") || resolve(dataDir, "crm"),
    evalConcurrency: Math.max(1, num("CRM_CONCURRENCY", 4)),
    main,
    relay: relayKey
      ? {
          apiKey: relayKey,
          baseUrl: str("RELAY_BASE_URL", "https://yunwu.ai/v1"),
          models: str("CHAT_MODELS")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        }
      : null,
    defaultChatModel: str("DEFAULT_CHAT_MODEL"),
    modelPrices: prices(str("MODEL_PRICES")),
    timeoutMs: num("AGENT_TIMEOUT", 600) * 1000,
    databaseUrl: str("DATABASE_URL"),
    langfuse:
      str("LANGFUSE_HOST") && key("LANGFUSE_PUBLIC_KEY") && key("LANGFUSE_SECRET_KEY")
        ? { host: str("LANGFUSE_HOST"), publicKey: key("LANGFUSE_PUBLIC_KEY"), secretKey: key("LANGFUSE_SECRET_KEY") }
        : null,
    langfuseUi: str("LANGFUSE_UI") || str("LANGFUSE_HOST"),
  };
}
