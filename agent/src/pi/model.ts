/** Model calls through pi-ai, with the sampling parameters and the rate limit of ../llm.ts. */
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { upstreamParams } from "../llm.js";
import type { ModelOption } from "../models.js";
import { waitForModel } from "../redis.js";

function modelWindow(id: string) {
  const key = "CRM_CONTEXT_WINDOW_" + id.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const n = Number(process.env[key] ?? process.env.CRM_CONTEXT_WINDOW);
  return Number.isSafeInteger(n) && n >= 8192 ? n : 128_000;
}

export const piModel = (m: ModelOption): Model<"openai-completions"> => ({
  id: m.id,
  name: m.id,
  api: "openai-completions",
  provider: m.provider,
  baseUrl: m.baseUrl.replace(/\/+$/, ""),
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, // priced in ../models.ts
  contextWindow: modelWindow(m.id),
  maxTokens: Number(upstreamParams(m.id).max_tokens),
  compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false, supportsStrictMode: false, maxTokensField: "max_tokens" },
});

/** `answerNow` keeps the tools in the prompt but asks for a final answer. */
export const modelStream = (m: ModelOption, answerNow: () => boolean, summary = false): StreamFn => (_model, context, options) =>
  streamSimple(piModel(m), context, {
    ...options,
    apiKey: m.apiKey,
    maxRetries: 2,
    toolChoice: summary ? undefined : answerNow() ? "none" : "auto",
    onPayload: (payload) => ({ ...(payload as object), ...upstreamParams(m.id), ...(summary && {max_tokens: 1600}) }),
    // Every attempt counts against the limit, retries included.
    fetch: async (url, init) => {
      await waitForModel(m.provider, m.id, options?.signal);
      return fetch(url, init);
    },
  });
