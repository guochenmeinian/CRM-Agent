/**
 * Minimal OpenAI-compatible chat-completions client.
 *
 * Request parameters mirror upstream ChatAgent.act → litellm.completion(custom_llm_provider="openai").
 * Non-reasoning models: {model, messages, max_tokens: 2000, temperature: 0, top_p: 1}.
 */
import { waitForModel } from "./redis.js";
import type { ModelOption, Usage } from "./models.js";
import type { Message, ToolCallMessage } from "./sandbox/crm/environment.js";
import type { ToolDefinition } from "./agent/tools/index.js";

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
  tools?: ToolDefinition[];
  /** "none" keeps the tools in the prompt but asks for a final answer. */
  toolChoice?: "auto" | "none";
  /** Stream the reply. `first` marks the first piece of an attempt: a retry starts the text again. */
  onText?: (delta: string, first: boolean) => void;
  signal?: AbortSignal;
}

export interface ChatResponse {
  content: string | null;
  toolCalls?: ToolCallMessage[];
  usage: Usage & { total: number };
}

export type ChatFn = (req: ChatRequest) => Promise<ChatResponse>;

/** Upstream sampling parameters for a model. */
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

/** Up to 2 retries, as in the OpenAI SDK. */
export const openaiChat: ChatFn = async ({ model, messages, tools, toolChoice, onText, signal }) => {
  const url = `${model.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const body = JSON.stringify({ model: model.id, messages, ...(tools && { tools, tool_choice: toolChoice ?? "auto" }), ...upstreamParams(model.id),
    ...(onText && { stream: true, stream_options: { include_usage: true } }) });
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    await waitForModel(model.provider, model.id, signal);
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
    let data: any;
    try {
      data = onText ? await readStream(res, onText) : await res.json();
    } catch (e) {
      if (signal?.aborted || !onText) throw e;
      last = e;
      continue;
    }
    const u = data.usage ?? {};
    const message = data.choices?.[0]?.message;
    const toolCalls: ToolCallMessage[] = (message?.tool_calls ?? []).map((c: any) => ({
      id: String(c.id),
      type: "function",
      function: { name: String(c.function?.name ?? ""), arguments: String(c.function?.arguments ?? "") },
    }));
    return {
      content: message?.content ?? null,
      ...(toolCalls.length && { toolCalls }),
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

const FLUSH_MS = 60;

/** Read a streamed completion into the shape of a normal one. Text is passed on in pieces of about 60 ms. */
async function readStream(res: Response, onText: NonNullable<ChatRequest["onText"]>): Promise<unknown> {
  let content = "", sent = 0, flushed = 0, buffer = "", finished = false;
  let usage: unknown;
  const calls: Array<{ id: string; function: { name: string; arguments: string } }> = [];
  const flush = () => {
    if (content.length === sent) return;
    onText(content.slice(sent), sent === 0);
    sent = content.length;
    flushed = Date.now();
  };
  const decoder = new TextDecoder();
  for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (!data) continue;
      if (data === "[DONE]") {
        finished = true;
        continue;
      }
      const chunk = JSON.parse(data);
      if (chunk.error) throw new LlmError(`LLM stream: ${JSON.stringify(chunk.error).slice(0, 300)}`);
      usage = chunk.usage ?? usage;
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) finished = true;
      content += choice?.delta?.content ?? "";
      for (const c of choice?.delta?.tool_calls ?? []) {
        const call = (calls[c.index ?? 0] ??= { id: "", function: { name: "", arguments: "" } });
        if (c.id) call.id = c.id;
        call.function.name += c.function?.name ?? "";
        call.function.arguments += c.function?.arguments ?? "";
      }
    }
    if (Date.now() - flushed >= FLUSH_MS) flush();
  }
  if (!finished) throw new LlmError("LLM stream ended early");
  flush();
  return { choices: [{ message: { content, tool_calls: calls.filter(Boolean) } }], usage };
}
