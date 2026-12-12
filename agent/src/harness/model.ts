/**
 * 模型调用的底层细节：
 *
 *   采样        temperature=0、seed=100（和 AppWorld 官方实验配置一样）
 *   重试        每次模型调用失败最多试 3 次，指数退避加抖动
 *   max_tokens  16384：推理模型的思考也算在输出里，太小会把整次回答截掉，回复变成空的
 *   关掉思考    thinkingOff：deepseek 等默认深度思考，一步几千 token，又慢又贵
 */
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export const TEMPERATURE = 0;
export const SEED = 100;
export const MAX_TOKENS = 16384;

/**
 * 关思考的请求参数，各家写法不同，发错了会 400：
 *   gpt-*（Turing 走 Azure）  reasoning_effort: "none"；不认 enable_thinking
 *   其他（DashScope 的 deepseek / qwen 等）  enable_thinking: false
 */
export function thinkingOff(modelId: string): Record<string, unknown> {
  return /(^|\/)gpt-/.test(modelId) ? { reasoning_effort: "none" } : { enable_thinking: false };
}
export const MAX_ATTEMPTS = 3;

type Schema = Record<string, any>;

// ------------------------------------------------------------------ 模型调用
/** 把异常包成 pi 认识的 error 事件 */
function errorEvent(model: Schema, err: unknown): Schema {
  const message = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error", errorMessage: err instanceof Error ? err.message : String(err), timestamp: Date.now() };
  return { type: "error", reason: "error", error: message };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type StreamFn = (model: any, context: any, options?: any) => any;

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true });
});

/** tenacity wait_exponential_jitter 的默认值：1s、2s、4s… 上限 60s，再加 0–1s 随机 */
export const backoffMs = (attempt: number) => Math.min(60, 2 ** (attempt - 1)) * 1000 + Math.random() * 1000;

/**
 * 包一层 pi 的 streamFn：
 *   1. temperature、max_tokens 用上面的值，请求体里加上 seed 和关思考的参数；
 *   2. 失败重试：在任何内容（文本、工具调用）流出之前出错才重试；已经流出内容再断，就按失败处理，
 *      因为已经推给前端的增量收不回来。非流式调用时，这等价于“整次调用失败就重试”。
 */
export function modelStream(inner: StreamFn, wait = backoffMs): StreamFn {
  return (model, context, options) => {
    const opts = {
      ...options, temperature: TEMPERATURE, maxTokens: MAX_TOKENS,
      onPayload: async (params: Schema, m: unknown) => {
        const next = (await options?.onPayload?.(params, m)) ?? params;
        return { ...next, seed: SEED, ...thinkingOff(String(next.model ?? "")) };
      },
    };
    const out = createAssistantMessageEventStream();
    (async () => {
      for (let attempt = 1; ; attempt++) {
        let pending: unknown[] = [];          // 还没流出的 start 事件
        let committed = false;
        let failure: Schema | null = null;
        try {
          for await (const e of await inner(model, context, opts)) {
            if (e.type === "error" && !committed) { failure = e; break; }
            if (e.type === "start" && !committed) { pending = [e]; continue; }
            if (!committed) { committed = true; pending.forEach((p) => out.push(p as never)); }
            out.push(e);
          }
        } catch (err) {
          failure = errorEvent(model, err);    // 传输层直接抛出的异常
          if (committed) { out.push(failure as never); return; }
        }
        if (!failure) return;
        if (failure.reason === "aborted" || opts.signal?.aborted || attempt >= MAX_ATTEMPTS) {
          out.push(failure as never);
          return;
        }
        await sleep(wait(attempt), opts.signal);
      }
    })();
    return out;
  };
}
