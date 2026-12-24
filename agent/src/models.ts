/**
 * 模型目录：有哪些模型可选、各自走哪个供应商、单价多少。
 *
 * 两类供应商：
 *   main   主模型：LLM_* 配置了就用它，否则 DEEPSEEK_*
 *   relay  中转站：RELAY_BASE_URL / RELAY_API_KEY，一个 key 下有多家模型（CHAT_MODELS 列出）
 * 统一按 OpenAI chat-completions 兼容接口传给 CRMArena-Pro ChatAgent。
 */
import type { Config } from "./config.js";

const VENDORS: Array<[string, string]> = [
  ["deepseek", "DeepSeek"],
  ["gpt", "OpenAI"],
  ["claude", "Anthropic"],
  ["gemini", "Google"],
  ["qwen", "Qwen"],
  ["glm", "Zhipu"],
  ["kimi", "Moonshot"],
  ["doubao", "ByteDance"],
];

export interface Usage {
  prompt: number;
  cache_read: number;
  output: number;
}

export interface ModelOption {
  id: string;
  provider: "main" | "relay";
  baseUrl: string;
  apiKey: string;
  price: [number, number, number] | null;
}

export const label = (m: ModelOption) => m.id.split("/").pop() ?? m.id;

export function publicModel(m: ModelOption, isDefault: boolean) {
  const l = label(m).toLowerCase();
  return {
    id: m.id,
    label: label(m),
    provider: m.provider,
    vendor: VENDORS.find(([k]) => l.startsWith(k))?.[1] ?? "",
    price: m.price ? { input_miss: m.price[0], input_hit: m.price[1], output: m.price[2] } : null,
    default: isDefault,
  };
}

export function cost(m: ModelOption, usage: Usage[]): number | null {
  if (!m.price) return null;
  const [miss, hit, out] = m.price;
  const total = usage.reduce((a, u) => a + (u.prompt - u.cache_read) * miss + u.cache_read * hit + u.output * out, 0);
  return Math.round(total) / 1e6;
}

const DEFAULT_PRICES: Record<string, [number, number, number]> = {
  "turing/gpt-5.4-mini": [0.675, 0.063, 4.05],
  "turing/gpt-5.6-terra": [1.8, 0.18, 10.8],
  "dashscope-intl/deepseek-v4.1-flash": [0.3, 0.03, 1.2],
};

export function catalog(config: Config): ModelOption[] {
  const out: ModelOption[] = [];
  const price = (id: string) => config.modelPrices[id] ?? DEFAULT_PRICES[id] ?? null;
  if (config.main) {
    out.push({
      id: config.main.model,
      provider: "main",
      baseUrl: config.main.baseUrl,
      apiKey: config.main.apiKey,
      price: price(config.main.model),
    });
  }
  for (const id of config.relay?.models ?? []) {
    if (out.some((o) => o.id === id)) continue;
    out.push({
      id,
      provider: "relay",
      baseUrl: config.relay!.baseUrl,
      apiKey: config.relay!.apiKey,
      price: price(id),
    });
  }
  return out;
}

export function resolveModel(config: Config, id = ""): ModelOption | null {
  const all = catalog(config);
  if (!id) return all.find((m) => m.id === config.defaultChatModel) ?? all.find(m => label(m).startsWith("deepseek")) ?? all[0] ?? null;
  return all.find((m) => m.id === id) ?? null;
}
