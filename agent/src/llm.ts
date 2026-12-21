/**
 * Minimal OpenAI-compatible chat-completions client.
 *
 * Request parameters mirror upstream ChatAgent.act → litellm.completion(custom_llm_provider="openai").
 * For non-reasoning models litellm sends exactly {model, messages, max_tokens: 2000, temperature: 0, top_p: 1}
 * (verified by capturing litellm's HTTP body), so this client sends the same body.
 */
import type { ModelOption, Usage } from "./models.js";
import type { Message } from "./sandbox/crm/environment.js";

/** Upstream ChatAgent model lists (crm_sandbox/agents/chat_agent.py @ 1bc73aa). */
const LONG_OUTPUT = new Set([
  "o1-mini",
  "o1-preview",
  "o1-2024-12-17",
  "deepseek-r1",
  "o3-mini-2025-01-31",
  "gemini-2.5-flash-preview-04-17",
  "gemini-2.5-flash-preview-04-17-thinking-4096",
  "gemini-2.5-pro-preview-03-25",
]);
const NO_TEMPERATURE = new Set(["o1-mini", "o1-preview", "o1-2024-12-17", "deepseek-r1", "o3-mini-2025-01-31"]);

export interface ChatRequest {
  model: ModelOption;
  messages: Message[];
  signal?: AbortSignal;
}

export interface ChatResponse {
  content: string | null;
  usage: Usage & { total: number };
}

export type ChatFn = (req: ChatRequest) => Promise<ChatResponse>;

/** Upstream sampling parameters for a model (paper setting: greedy decoding, 2000 output tokens). */
export function upstreamParams(modelId: string): Record<string, unknown> {
  const p: Record<string, unknown> = { max_tokens: LONG_OUTPUT.has(modelId) ? 50000 : 2000 };
  if (!NO_TEMPERATURE.has(modelId)) p.temperature = 0.0;
  if (modelId !== "o3-mini-2025-01-31") p.top_p = 1.0;
  return p;
}

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Same retry budget as the OpenAI SDK default that litellm uses (2 retries). */
export const openaiChat: ChatFn = async ({ model, messages, signal }) => {
  const url = `${model.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const body = JSON.stringify({ model: model.id, messages, ...upstreamParams(model.id) });
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${model.apiKey}` },
        body,
        signal,
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      last = e;
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      last = new LlmError(`LLM HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
      if (RETRYABLE.has(res.status)) continue;
      throw last;
    }
    const data: any = await res.json();
    const u = data.usage ?? {};
    return {
      content: data.choices?.[0]?.message?.content ?? null,
      usage: {
        prompt: Number(u.prompt_tokens) || 0,
        cache_read: Number(u.prompt_tokens_details?.cached_tokens) || 0,
        output: Number(u.completion_tokens) || 0,
        total: Number(u.total_tokens) || 0,
      },
    };
  }
  throw last instanceof Error ? last : new LlmError(String(last));
};
