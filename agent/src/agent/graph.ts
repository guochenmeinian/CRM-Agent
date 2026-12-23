/**
 * The agent loop as a LangGraph StateGraph.
 *
 *   START → agent → guard ─┬─ query / tool calls → tools ──┐
 *             ▲            ├─ answer ───────────→ respond ─┤
 *             │            └─ neither ─────────────────────┤
 *             └──────── loop: until done or the turn budget is spent ──→ END
 *
 * One loop, two configurations:
 *   with tools     the model calls the tools of scripts/crm_tools.py, several per step if independent
 *   without tools  official CRMArena-Pro baseline: <execute> / <respond> text actions, one per step
 */
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import type { ChatFn } from "../llm.js";
import type { ModelOption, Usage } from "../models.js";
import type { CrmEnv, EnvOpened, EnvStepResult, Message } from "../sandbox/crm/environment.js";
import type { Emit, ToolCall } from "../sandbox/types.js";
import { parseAction, parseAnswer, queryKind, type Action } from "./actions.js";
import { reminder } from "./prompts.js";
import { parseArgs, type ToolDefinition } from "./tools/index.js";
import { executeStep, type Catalog } from "./tools/datasets.js";
import { traced } from "./tracing.js";

export type EndReason = NonNullable<EnvStepResult["info"]["end_reason"]>;

const append = <T>() => Annotation<T[]>({ reducer: (a, b) => a.concat(b), default: () => [] });
const value = <T>(init: T) => Annotation<T>({ reducer: (_, b) => b, default: () => init });

export const State = Annotation.Root({
  messages: append<Message>(),
  /** The action taken from the latest model output; null when there was none. */
  action: value<Action | null>(null),
  /** Agent turns since the last respond (upstream current_agent_turn). */
  turn: value(0),
  /** Model calls in this invocation: a hard cap on top of the turn budget. */
  steps: value(0),
  /** end_reason of the latest step, as upstream info["end_reason"]. */
  end: value<EndReason | null>(null),
  done: value(false),
  reward: value<unknown>(0),
  userTurn: value(0),
  usage: append<Usage>(),
  calls: append<ToolCall>(),
  datasets: value<Catalog>({}),
  currentDataset: value<string | null>(null),
});
export type GraphState = typeof State.State;
export type GraphUpdate = Partial<GraphState>;

export interface GraphContext {
  thread: string;
  store: import("./tools/store.js").ResultStore;
  ep: EnvOpened;
  env: CrmEnv;
  chat: ChatFn;
  model: ModelOption;
  emit: Emit;
  signal: AbortSignal;
  /** Absent for the baseline. */
  coreCatalog?: import("./prompts.js").Catalog;
  tools?: ToolDefinition[];
  /** Emit the reply while it is generated. */
  stream?: boolean;
  maxSteps: number;
}

const RESULT_CHARS = 24000;
const PREVIEW_CHARS = 800;

export function buildGraph(ctx: GraphContext) {
  const { ep, env, emit } = ctx;

  async function agent(s: GraphState): Promise<GraphUpdate> {
    const step = s.steps + 1;
    emit({ type: "step_start", step });
    // The last allowed turn has to be an answer.
    const last = s.turn + 1 >= ep.max_turns || step >= ctx.maxSteps;
    const res = await ctx.chat({
      model: ctx.model,
      messages: s.messages,
      signal: ctx.signal,
      ...(ctx.stream && {
        onText: (delta: string, first: boolean) => {
          if (first) emit({ type: "step_start", step });
          emit({ type: "text", step, delta });
        },
      }),
      ...(ctx.tools && { tools: ctx.tools, toolChoice: last ? "none" : "auto" }),
    });
    const content = res.content?.trim() ?? "";
    const requests = ctx.tools ? res.toolCalls : undefined;
    let action: Action | null;
    if (requests?.length) action = { name: "tools", content: requests.map((c) => ({ id: c.id, ...c.function })) };
    else if (ctx.tools) action = parseAnswer(content);
    else action = parseAction(content);
    if (!ctx.stream) emit({ type: "text", step, delta: content });
    emit({ type: "step_end", step, usage: null });
    const { prompt, cache_read, output } = res.usage;
    return {
      messages: [{ role: "assistant", content, ...(requests?.length && { tool_calls: requests }) }],
      action,
      turn: s.turn + 1,
      steps: step,
      end: null,
      usage: [{ prompt, cache_read, output }],
    };
  }

  async function guard(s: GraphState): Promise<GraphUpdate> {
    if (s.action) return {};
    const content = s.messages.at(-1)?.content ?? "";
    return {
      messages: [{ role: "user", content: reminder(Boolean(ctx.tools)) }],
      end: { source: "agent", message: "Invalid action", content },
    };
  }

  async function tools(s: GraphState): Promise<GraphUpdate> {
    const action = s.action!;
    const seq = s.calls.length + 1;
    const start = Date.now();
    if (action.name === "tools") {
      action.content.forEach((c, i) => emit({ type: "tool_start", seq: seq + i, tool: c.name, args: parseArgs(c.arguments), turn: s.steps, ms: 0 }));
      if (!ctx.coreCatalog) throw Error("Missing CRM catalog");
      const { outputs: outcomes, refs, next } = await executeStep(ctx,
        {catalog:ctx.coreCatalog, tools:ctx.tools ?? []}, action.content, seq, s.datasets ?? {}, s.currentDataset);
      const calls = outcomes.map((o, i): ToolCall => ({
        lineage: o.lineage, seq: seq + i, tool: action.content[i].name, args: o.args, turn: s.steps, ms: o.ms, ok: o.ok, result: o.text.slice(0, RESULT_CHARS),
      }));
      for (const c of calls) emit({ type: "tool_end", ...c, result: undefined, preview: c.result.slice(0, PREVIEW_CHARS) });
      return {
        messages: outcomes.map((o, i) => ({ role: "tool", content: o.text, tool_call_id: action.content[i].id })),
        calls,
        datasets: refs, currentDataset: next,
      };
    }
    if (action.name !== "execute") throw Error("respond is handled by the respond node");
    const tool = queryKind(action.content);
    const args = { query: action.content, kind: tool };
    emit({ type: "tool_start", seq, tool, args, turn: s.steps, ms: 0 });
    const step = await env.step(action);
    const ms = Date.now() - start;
    const ok = step.info.end_reason?.source !== "agent";
    const result = step.observation;
    emit({ type: "tool_end", seq, tool, turn: s.steps, ms, ok, preview: result.slice(0, PREVIEW_CHARS) });
    return {
      messages: step.done ? [] : [{ role: "user", content: `Salesforce instance output: ${result}` }],
      calls: [{ seq, tool, args, turn: s.steps, ms, ok, result: result.slice(0, RESULT_CHARS) }],
      end: step.info.end_reason ?? null,
      done: step.done,
      reward: step.reward,
      userTurn: step.current_user_turn,
    };
  }

  async function respond(s: GraphState): Promise<GraphUpdate> {
    const r = await env.step(s.action as Action & { name: "respond" });
    return {
      messages: r.done ? [] : [{ role: "user", content: r.observation }],
      turn: 0,
      done: r.done,
      end: r.info.end_reason ?? null,
      reward: r.reward,
      userTurn: r.current_user_turn,
    };
  }

  const loop = (s: GraphState) => (s.done || s.turn >= ep.max_turns || s.steps >= ctx.maxSteps ? END : "agent");

  return new StateGraph(State)
    .addNode("agent", traced("agent", ctx.model.id, agent))
    .addNode("guard", traced("guard", ctx.model.id, guard))
    .addNode("tools", traced("tools", ctx.model.id, tools))
    .addNode("respond", traced("respond", ctx.model.id, respond))
    .addEdge(START, "agent")
    .addEdge("agent", "guard")
    .addConditionalEdges("guard", (s) => (!s.action ? loop(s) : s.action.name === "respond" ? "respond" : "tools"), [
      "agent",
      "tools",
      "respond",
      END,
    ])
    .addConditionalEdges("tools", loop, ["agent", END])
    .addConditionalEdges("respond", loop, ["agent", END]);
}
