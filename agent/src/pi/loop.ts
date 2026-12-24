/**
 * The agent loop on pi. pi calls the model, checks tool arguments, runs tools in parallel and streams events.
 * This file adds what is specific to a CRM episode:
 *
 *   tools        pi/tools.ts exposes named datasets and on-demand business guidance
 *   finishTurn   submit an answer, remind after an empty one, stop when the turn budget is spent
 *   subscribe    pi events → the events, records and spans of this project
 */
import { Agent, type AgentMessage, type AgentTool, type StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, TextContent, ToolCall as PiToolCall } from "@earendil-works/pi-ai";
import { context, type Span } from "@opentelemetry/api";
import { compactPrompt } from "../agent/prompts.js";
import { comparisonReminder } from "./comparison.js";
import { decideTurn, LAST_CALL } from "./turn.js";
import type { Core } from "../agent/tools/core.js";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { buildContext, contextBudget } from "./context.js";
import { ToolSession } from "./tool-session.js";
import type { ResultStore } from "../agent/tools/store.js";
import type { ModelOption, Usage } from "../models.js";
import { attrs, fail, inSpan, tracer } from "../obs/trace.js";
import type { CrmEnv, EnvOpened, EnvStepResult, Message } from "../sandbox/crm/environment.js";
import type { Emit, ToolCall } from "../sandbox/types.js";
import { modelStream, piModel } from "./model.js";
import type { Thread } from "./threads.js";

const RESULT_CHARS = 24000;
const PREVIEW_CHARS = 800;
const FLUSH_MS = 60;

export interface LoopOptions {
  off?: import("./features.js").Disabled;
  ep: EnvOpened;
  store: ResultStore;
  thread: string;
  env: CrmEnv;
  core: Core;
  model: ModelOption;
  emit: Emit;
  signal: AbortSignal;
  maxSteps: number;
  contextBudget?: number;
  /** Emit the reply while it is generated. */
  stream?: boolean;
  /** Replaces the model in tests. */
  streamFn?: (answerNow: () => boolean) => StreamFn;
}

type ContextStep = Awaited<ReturnType<typeof buildContext>>["stats"] & { step: number; prompt: number };

export interface LoopResult {
  contextSteps: ContextStep[];
  thread: Thread;
  /** Messages added by this run. */
  fresh: Message[];
  answer: string;
  last: EnvStepResult | null;
  end: EnvStepResult["info"]["end_reason"] | null;
  turn: number;
  calls: ToolCall[];
  usage: Usage[];
}

const textOf = (content: string | Array<{ type: string }>) =>
  typeof content === "string" ? content : content.filter((c): c is TextContent => c.type === "text").map((c) => c.text).join("");
const callsOf = (m: AssistantMessage) => m.content.filter((c): c is PiToolCall => c.type === "toolCall");
const user = (content: string): AgentMessage => ({ role: "user", content, timestamp: Date.now() });

/** pi message → the message shape of the run records. */
function recorded(m: AgentMessage): Message {
  const content = textOf(m.content);
  if (m.role === "toolResult") return { role: "tool", content, tool_call_id: m.toolCallId };
  const requests = m.role === "assistant" ? callsOf(m) : [];
  return {
    role: m.role,
    content,
    ...(requests.length && {
      tool_calls: requests.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.arguments) } })),
    }),
  };
}

export async function runLoop(o: LoopOptions, opening: { system: string } & (Thread | {}), input: string): Promise<LoopResult> {
  const { ep, env, core, emit } = o;
  const saved = "messages" in opening ? opening : null;
  const session = new ToolSession(o, saved);
  const calls: ToolCall[] = [];
  const usage: Usage[] = [];
  const contextSteps: ContextStep[] = [];
  let pendingContext: Awaited<ReturnType<typeof buildContext>>["stats"] | undefined;
  let steps = 0;
  let compared = false;
  let userStart = 0;
  let turn = 0; // model calls since the last answer
  let answer = "";
  let last: EnvStepResult | null = null;
  let end: LoopResult["end"] = null;

  const parent = context.active();

  const tools = core.tools.map(({ function: f }): AgentTool<any> => ({
    name: f.name,
    label: f.name.replaceAll("_", " "),
    description: f.description,
    parameters: f.parameters as object,
    execute: (id, args) => context.with(parent, () =>
      inSpan(f.name, attrs({ "langfuse.observation.type": "tool", "langfuse.observation.metadata.step": steps }), async (span) => {
        const r = await session.execute(id, f.name, args);
        if (!r.ok) fail(span, `${f.name} failed`);
        span.setAttributes(attrs({ "langfuse.observation.output": { ok: r.ok, resultChars: r.text.length } }));
        return { content: [{ type: "text" as const, text: r.text }], details: { args: r.args, lineage: r.lineage }, isError: !r.ok };
      })),
  }));

  /** Asked before a model call, it means that this call is the last one and has to be an answer. */
  const spent = () => turn >= ep.max_turns || steps >= o.maxSteps;

  const model = piModel(o.model);
  const limit = model.contextWindow - model.maxTokens - 2048;
  if (limit <= 0) throw Error("Model context window too small for configured output tokens");
  const budget = Math.min(limit, o.contextBudget ?? contextBudget(limit));
  let checkpoint = saved?.checkpoint;
  const summarize = async (source: string) => {
    const stream = o.streamFn?.(() => true) ?? modelStream(o.model, () => true, true);
    const result = await (await stream(model, normalizeContext({
      systemPrompt: compactPrompt,
      messages: [{role:"user",content:source,timestamp:0}],
    }), {signal:o.signal})).result();
    const u = result.usage;
    usage.push({prompt:u.input+u.cacheRead+u.cacheWrite,cache_read:u.cacheRead,output:u.output});
    if (result.stopReason !== "stop") throw Error("Incomplete summary");
    return textOf(result.content);
  };

  const agent = new Agent({
    initialState: { model, tools, systemPrompt: opening.system, messages: saved?.messages.filter(m => m.role !== "system") },
    transformContext: async history => {
      const view = await buildContext(history,checkpoint,limit,budget,summarize);
      o.signal.throwIfAborted();
      checkpoint = view.checkpoint;
      const {messages,stats} = view;
      pendingContext = stats;
      generation?.setAttributes(attrs({"langfuse.observation.metadata.context":stats}));
      return spent() ? [...messages, user(LAST_CALL)] : messages;
    },
    streamFn: (o.streamFn ?? ((now) => modelStream(o.model, now)))(spent),
    finishTurn: async ({ message }) => {
      const decision = decideTurn(message);
      if (decision.kind === "end") return { action: "end" };
      if (decision.kind === "tools") return spent() ? { action: "end" } : undefined;
      if (decision.kind === "retry") {
        end = { source: "agent", message: decision.reason, content: textOf(message.content) };
        if (spent()) return { action: "end" };
        agent.steer(user(decision.reminder));
        return;
      }
      // Leave budget for one analysis and one final reply. Never force an unbounded loop.
      if (o.off !== "comparison" && !compared && turn + 2 <= ep.max_turns && steps + 2 <= o.maxSteps) {
        const hint = comparisonReminder(decision.content, calls.slice(userStart), o.off !== "sql");
        if (hint) {
          compared = true;
          agent.steer(user(hint));
          return;
        }
      }
      last = await env.step({ name: "respond", content: decision.content });
      end = last.info.end_reason ?? null;
      if (last.done) {
        answer = decision.content;
        return { action: "end" };
      }
      turn = 0;
      compared = false;
      userStart = calls.length;
      if (spent()) return { action: "end" };
      agent.steer(user(last.observation)); // the simulated user replied
    },
  });

  let generation: Span | undefined;
  let text = "", sent = 0, flushed = 0;
  const flush = () => {
    if (text.length > sent) emit({ type: "text", step: steps, delta: text.slice(sent) });
    sent = text.length;
    flushed = Date.now();
  };
  agent.subscribe((e) => {
    if (e.type === "turn_start") {
      steps++;
      turn++;
      end = null;
      text = "";
      sent = 0;
      emit({ type: "step_start", step: steps });
      generation = tracer().startSpan("agent", { attributes: attrs({
        "langfuse.observation.type": "generation",
        "langfuse.observation.model.name": o.model.id,
        "langfuse.observation.metadata.step": steps,
      }) }, parent);
    } else if (e.type === "message_update" && e.assistantMessageEvent.type === "text_delta") {
      text += e.assistantMessageEvent.delta;
      if (o.stream && Date.now() - flushed >= FLUSH_MS) flush();
    } else if (e.type === "message_end" && e.message.role === "assistant") {
      const m = e.message;
      const u = { prompt: m.usage.input + m.usage.cacheRead + m.usage.cacheWrite, cache_read: m.usage.cacheRead, output: m.usage.output };
      usage.push(u);
      text = textOf(m.content);
      flush();
      const contextStep = pendingContext && { ...pendingContext, step: steps, prompt: u.prompt };
      if (contextStep) contextSteps.push(contextStep);
      pendingContext = undefined;
      emit({ type: "step_end", step: steps, usage: u, contextStep });
      const requested = callsOf(m);
      session.plan(requested, calls.length);
      generation?.setAttributes(attrs({
        "langfuse.observation.usage_details": { input: u.prompt, output: u.output, total: u.prompt + u.output, cached_tokens: u.cache_read },
        "langfuse.observation.output": { calls: requested.length, stop: m.stopReason },
      }));
      if (m.errorMessage) fail(generation!, m.errorMessage);
      generation?.end();
    } else if (e.type === "tool_execution_start") {
      emit({ type: "tool_start", seq: session.call(e.toolCallId).seq, tool: e.toolName, args: e.args, turn: steps, ms: 0 });
    } else if (e.type === "tool_execution_end") {
      const result = textOf(e.result.content).slice(0, RESULT_CHARS);
      const { seq, args } = session.call(e.toolCallId);
      const call = { seq, lineage: e.result.details?.lineage, tool: e.toolName, args: e.result.details?.args ?? args, turn: steps, ms: Math.round(e.durationMs ?? 0), ok: !e.isError };
      calls.push({ ...call, result });
      emit({ type: "tool_end", ...call, preview: result.slice(0, PREVIEW_CHARS) });
    }
  });

  const stop = () => agent.abort();
  o.signal.addEventListener("abort", stop, { once: true });
  const before = agent.state.messages.length;
  try {
    o.signal.throwIfAborted();
    await agent.prompt(input);
  } finally {
    o.signal.removeEventListener("abort", stop);
  }
  o.signal.throwIfAborted();
  if (agent.state.errorMessage) throw Error(agent.state.errorMessage);

  return {
    thread: { messages: agent.state.messages, checkpoint, ...session.snapshot() },
    fresh: agent.state.messages.slice(saved ? before : 0).map(recorded),
    answer, last, end, turn, usage, contextSteps,
    calls: calls.sort((a, b) => a.seq - b.seq),
  };
}
