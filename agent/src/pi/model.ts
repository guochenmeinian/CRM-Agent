/** Model calls through pi-ai, with the sampling parameters and the rate limit of ../llm.ts. */
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { upstreamParams } from "../llm.js";
import type { ModelOption } from "../models.js";
import { waitForModel } from "../redis.js";

export const piModel = (m: ModelOption): Model<"openai-completions"> => ({
  id: m.id,
  name: m.id,
  api: "openai-completions",
  provider: m.provider,
  baseUrl: m.baseUrl.replace(/\/+$/, ""),
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, // priced in ../models.ts
  contextWindow: 128_000,
  maxTokens: Number(upstreamParams(m.id).max_tokens),
  compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false, supportsStrictMode: false, maxTokensField: "max_tokens" },
});

/** `answerNow` keeps the tools in the prompt but asks for a final answer. */
export const modelStream = (m: ModelOption, answerNow: () => boolean): StreamFn => (_model, context, options) =>
  streamSimple(piModel(m), context, {
    ...options,
    apiKey: m.apiKey,
    maxRetries: 2,
    toolChoice: answerNow() ? "none" : "auto",
    onPayload: (payload) => ({ ...(payload as object), ...upstreamParams(m.id) }),
    // Every attempt counts against the limit, retries included.
    fetch: async (url, init) => {
      await waitForModel(m.provider, m.id, options?.signal);
      return fetch(url, init);
    },
  });
