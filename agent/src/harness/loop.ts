/**
 * Agent 一“轮”：照搬 AppWorld 官方 ReAct Code Agent 的循环，跑在 pi（@earendil-works/pi-agent-core）的 Agent 上。
 *
 * 输入：提示词消息（第一轮是官方模板切出来的整段对话，最后一条是题目；后续轮只有一条新题目），多轮对话时还有上一轮结束时的完整上下文。
 * 没有 system prompt，也不给模型工具定义。每一步：
 *   1. 模型回一段话，里面一个 ```python 代码块；
 *   2. 取第一个代码块执行（agents/react.ts 的 extractCode，回复截到这个块为止）；
 *   3. 输出原样包成 "Output:\n```\n...```" 作为下一条用户消息（pi 的 steer 队列），接着调模型。
 * 交卷（执行结果带 terminate）或到 maxSteps 就停。采样、重试见 model.ts；消息格式转换见 messages.ts。
 */
import { Agent } from "@earendil-works/pi-agent-core";
import { context, trace, type Context, type Span } from "@opentelemetry/api";
import { attrs, child, fail, json } from "../obs/trace.js";
import { extractCode, outputMessage, proseOf, type PromptMessage } from "../agents/react.js";
import { chatOf, lastAssistantText, textOf, transcriptOf, usageOf, usagesOf, type AnyMsg, type TranscriptItem } from "./messages.js";
import { modelStream } from "./model.js";
import type { ModelOption, ModelRegistry, Usage } from "../models.js";
import type { ToolResult } from "../sandbox/types.js";

export type { TranscriptItem } from "./messages.js";

/** 执行一段代码；turn 是第几次模型调用（1 起） */
export type CallTool = (name: string, args: Record<string, unknown>, turn: number) => Promise<ToolResult>;

/** 跑的过程中推给前端的事件；step = 第几次模型调用（1 起） */
export type StepEvent =
  | { type: "step_start"; step: number }
  | { type: "text"; step: number; delta: string }
  | { type: "step_end"; step: number; toolCalls: string[]; usage: Usage | null };

export interface TurnRequest {
  model: ModelOption;
  /** 这一轮新加的消息，最后一条是题目 */
  messages: PromptMessage[];
  callTool: CallTool;
  maxSteps: number;
  timeoutMs: number;
  onEvent?: (e: StepEvent) => void;
  /** 多轮对话：上一轮结束时的完整上下文（pi 的消息），接着它说 */
  history?: unknown[];
}

export interface TurnResult {
  answer: string;
  error: string;
  steps: number;
  usage: Usage[];
  /** 这一轮的题目和之后的模型回复、执行输出 */
  transcript: TranscriptItem[];
  /** 这一轮结束时的完整上下文（含之前几轮），下一轮接着用 */
  messages: unknown[];
  /** 题目之前的提示词消息（官方模板的说明、示范和注意事项），按 "USER:" / "ASSISTANT:" 拼回原文 */
  prompt?: string;
}

/** 可替换的“跑一轮”：真实实现用 pi，测试用剧本 */
export type TurnRunner = (req: TurnRequest) => Promise<TurnResult>;

/** 一次模型调用的用量 → span 属性：pi 的字段名、OTel GenAI 约定、Langfuse 用量与费用明细 */
function usageAttrs(model: ModelOption, u: Usage) {
  const fresh = u.prompt - u.cache_read;
  const p = model.price;
  const costs = p ? { input: (fresh * p[0]) / 1e6, input_cached_tokens: (u.cache_read * p[1]) / 1e6, output: (u.output * p[2]) / 1e6 } : null;
  return attrs({
    "pi.ai.usage.input_tokens": fresh, "pi.ai.usage.cache_read_tokens": u.cache_read, "pi.ai.usage.output_tokens": u.output,
    "gen_ai.usage.input_tokens": u.prompt, "gen_ai.usage.output_tokens": u.output,
    "langfuse.observation.usage_details": { input: fresh, input_cached_tokens: u.cache_read, output: u.output },
    "langfuse.observation.cost_details": costs && { ...costs, total: costs.input + costs.input_cached_tokens + costs.output },
  });
}

/** 工具调用包一层 span（挂在 agent span 下），trace 里每段代码执行是一个 tool 节点 */
async function tracedCall(parent: Context, step: number, name: string, args: Record<string, unknown>, callTool: CallTool) {
  const span = child(parent, `tool ${name}`, attrs({
    "langfuse.observation.type": "tool", "gen_ai.tool.name": name, "oa.step": step,
    "langfuse.observation.input": json(args),
  }));
  try {
    const r = await context.with(trace.setSpan(parent, span), () => callTool(name, args, step));
    span.setAttribute("langfuse.observation.output", json(r.text, 8000));
    if (!r.ok) fail(span, r.text.slice(0, 300));
    return r;
  } catch (e) {
    fail(span, e);
    throw e;
  } finally {
    span.end();
  }
}

/** 代码执行在 pi 的 Agent 里只有这一种“工具” */
export const EXECUTE = "execute";

const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const userMsg = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
/** 模板里的示范回复：当作之前的 assistant 消息放进上下文 */
const assistantMsg = (text: string, model: ModelOption) => ({ role: "assistant", content: [{ type: "text", text }],
  api: "openai-completions", provider: model.provider, model: model.id, usage: ZERO, stopReason: "stop", timestamp: Date.now() });

/** 真实实现：pi Agent 跑一轮。 */
export function piRunner(registry: ModelRegistry): TurnRunner {
  return async (req) => {
    const history = Array.isArray(req.history) ? req.history : [];
    const preamble = req.messages.slice(0, -1);
    const task = req.messages.at(-1)!;
    const before = [...history, ...preamble.map((m) => (m.role === "user" ? userMsg(m.content) : assistantMsg(m.content, req.model)))];
    let step = 0;
    // 可观测：这一轮一个 agent span，挂在调用方的 eval span 下；没开追踪时全是空操作
    const agentSpan = child(context.active(), "agent", attrs({
      "langfuse.observation.type": "agent", "gen_ai.request.model": req.model.id,
      "langfuse.observation.input": task.content, "oa.history_messages": history.length, "oa.max_steps": req.maxSteps,
    }));
    const agentCtx = trace.setSpan(context.active(), agentSpan);
    let gen: Span | null = null;          // 当前这次模型调用的 span
    let firstChunk = false;
    const agent: Agent = new Agent({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      initialState: { systemPrompt: "", model: registry.resolve(req.model), tools: [], messages: before as any },
      streamFn: modelStream(registry.streamFn),
      // 一步 = 一次模型调用 + 执行它的代码。执行完没交卷、没到步数，就把输出作为下一条用户消息接着调模型
      shouldStopAfterTurn: async ({ message }) => {
        const m = message as unknown as { content: Array<{ type: string; text?: string }>; stopReason?: string };
        if (m.stopReason === "error" || m.stopReason === "aborted") return true;
        const { code, content } = extractCode(textOf(m.content));
        m.content = [{ type: "text", text: `${content}\n\n` }];       // 官方：回复截到第一个代码块，再接两个换行
        const r = await tracedCall(agentCtx, step, EXECUTE, { code }, req.callTool);
        if (r.terminate || step >= req.maxSteps) return true;
        agent.steer(userMsg(outputMessage(r.text)) as never);
        return false;
      },
    });
    agent.subscribe((e) => {
      if (e.type === "turn_start") {
        step += 1;       // 不能写在 onEvent?.(...) 的参数里：没有 onEvent 时整个调用连同参数都会被跳过
        req.onEvent?.({ type: "step_start", step });
        gen?.end();
        firstChunk = false;
        gen = child(agentCtx, "generation", attrs({
          "langfuse.observation.type": "generation", "oa.step": step,
          "gen_ai.system": req.model.provider, "gen_ai.request.model": req.model.id, "pi.ai.model": req.model.id,
          "langfuse.observation.model.name": req.model.id,
        }));
      }
      if (e.type === "message_update" && !firstChunk && gen) {
        // 首 token 时间（TTFT）
        firstChunk = true;
        gen.setAttribute("langfuse.observation.completion_start_time", new Date().toISOString());
      }
      if (e.type === "message_start" && (e.message as AnyMsg).role === "assistant" && gen) {
        // 这时上下文已包含题目和上一步的执行输出 = 模型这次请求实际看到的内容
        gen.setAttribute("langfuse.observation.input", json(chatOf(agent.state.messages as AnyMsg[]), 60_000));
      }
      else if (e.type === "message_update" && e.assistantMessageEvent.type === "text_delta") {
        req.onEvent?.({ type: "text", step, delta: e.assistantMessageEvent.delta });
      } else if (e.type === "message_end" && (e.message as AnyMsg).role === "assistant") {
        const m = e.message as AnyMsg;
        const usage = usageOf(m);
        req.onEvent?.({ type: "step_end", step, toolCalls: [EXECUTE], usage });
        if (gen) {
          gen.setAttributes(attrs({
            "langfuse.observation.output": json({ role: "assistant", content: textOf(m.content) }),
            "pi.ai.response.stop_reason": (m as { stopReason?: string }).stopReason,
          }));
          if (usage) gen.setAttributes(usageAttrs(req.model, usage));
          const err = (m as { errorMessage?: string }).errorMessage;
          if (err) fail(gen, err);
          gen.end();
          gen = null;
        }
      }
    });

    const prompt = preamble.map((m) => `${m.role.toUpperCase()}:\n${m.content}`).join("");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), req.timeoutMs); });
    const freshOf = () => (agent.state.messages as AnyMsg[]).slice(before.length);
    // 出错时上下文原样退回上一轮的（这一轮做了一半，不接着它说）
    const failed = (error: string, fresh: AnyMsg[] = []): TurnResult =>
      ({ answer: "", error, steps: step, usage: usagesOf(fresh), transcript: transcriptOf(fresh), messages: history });
    const finish = (r: TurnResult): TurnResult => {
      gen?.end();
      const t = r.usage.reduce((a, u) => ({ prompt: a.prompt + u.prompt, cache_read: a.cache_read + u.cache_read, output: a.output + u.output }),
        { prompt: 0, cache_read: 0, output: 0 });
      agentSpan.setAttributes(attrs({ "langfuse.observation.output": r.answer, "oa.steps": r.steps,
        "oa.tokens.prompt": t.prompt, "oa.tokens.cache_read": t.cache_read, "oa.tokens.output": t.output }));
      if (r.error) fail(agentSpan, r.error);
      agentSpan.end();
      return { ...r, ...(prompt ? { prompt } : {}) };
    };
    try {
      const outcome = await Promise.race([agent.prompt(task.content).then(() => "done" as const), timeout]);
      if (outcome === "timeout") {
        agent.abort();
        return finish(failed(`agent timeout after ${req.timeoutMs}ms`, freshOf()));
      }
    } catch (e) {
      return finish(failed(`agent error: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      clearTimeout(timer);
    }
    const fresh = freshOf();
    const said = lastAssistantText(fresh);
    if (agent.state.errorMessage && !said) return finish(failed(`agent error: ${agent.state.errorMessage}`, fresh));
    const last = fresh.at(-1) as { role?: string; stopReason?: string } | undefined;
    if (!said && last?.role === "assistant" && last.stopReason === "length") return finish(failed("output truncated: hit max_tokens", fresh));
    return finish({ answer: proseOf(said), error: "", steps: step, usage: usagesOf(fresh), transcript: transcriptOf(fresh),
      messages: agent.state.messages });
  };
}
