/**
 * The official CRMArena-Pro ReAct loop (upstream ChatAgent.act @ 1bc73aa) as a LangGraph StateGraph.
 *
 *   START → agent → guard ─┬─ execute / <tool> → tools ──┐
 *             ▲            ├─ respond ─────────→ respond ┤
 *             │            └─ invalid ──────────────────┤
 *             └──────── loop: until done or the turn budget is spent ──→ END
 *
 * Everything a run produces lives in the graph state, so a checkpointer can save and restore a whole thread.
 * Upstream semantics kept: an invalid action costs a turn and gets REACT_RULE_STRING back; query output goes back
 * in full as "Salesforce instance output: …"; respond resets the turn counter; the last step's end_reason decides
 * the failure reason, else "Max turns reached".
 */
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import type { ChatFn } from "../llm.js";
import type { ModelOption, Usage } from "../models.js";
import type { CrmEnv, EnvOpened, EnvStepResult, Message } from "../sandbox/crm/environment.js";
import type { Emit, Row, ToolCall } from "../sandbox/types.js";
import { parseAction, toolName, type Action } from "./actions.js";
import { queryError, Workspace } from "./extensions.js";
import { traced } from "./tracing.js";

export type EndReason = NonNullable<EnvStepResult["info"]["end_reason"]>;

const append = <T>() => Annotation<T[]>({ reducer: (a, b) => a.concat(b), default: () => [] });
const value = <T>(init: T) => Annotation<T>({ reducer: (_, b) => b, default: () => init });

export const State = Annotation.Root({
  /** The conversation sent to the model, starting with the official system prompt. */
  messages: append<Message>(),
  /** The action parsed from the latest model output; null when invalid or rejected by guard. */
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
  /** Extensions workspace: stored query results r1, r2… */
  results: Annotation<Record<string, Row[]>>({ reducer: (a, b) => ({ ...a, ...b }), default: () => ({}) }),
});
export type GraphState = typeof State.State;
export type GraphUpdate = Partial<GraphState>;

export interface GraphContext {
  ep: EnvOpened;
  env: CrmEnv;
  chat: ChatFn;
  model: ModelOption;
  emit: Emit;
  signal: AbortSignal;
  extensions: boolean;
  maxSteps: number;
}

export function buildGraph(ctx: GraphContext) {
  const { ep, env, emit } = ctx;

  async function agent(s: GraphState): Promise<GraphUpdate> {
    const step = s.steps + 1;
    emit({ type: "step_start", step });
    const res = await ctx.chat({ model: ctx.model, messages: s.messages, signal: ctx.signal });
    const content = res.content?.trim() ?? "";
    emit({ type: "text", step, delta: content });
    emit({ type: "step_end", step, usage: null });
    const { prompt, cache_read, output } = res.usage;
    return {
      messages: [{ role: "assistant", content }],
      action: parseAction(content, ctx.extensions),
      turn: s.turn + 1,
      steps: step,
      end: null,
      usage: [{ prompt, cache_read, output }],
    };
  }

  async function guard(s: GraphState): Promise<GraphUpdate> {
    if (!s.action) {
      const content = s.messages.at(-1)?.content ?? "";
      return { messages: [{ role: "user", content: ep.rule }], end: { source: "agent", message: "Invalid action", content } };
    }
    const problem = ctx.extensions && s.action.name === "execute" ? queryError(s.action.content, ep.schema) : "";
    if (!problem) return {};
    return {
      action: null,
      messages: [{ role: "user", content: "Query rejected: " + problem }],
      end: { source: "agent", message: "SOQL/SOSL query error", content: problem },
    };
  }

  async function tools(s: GraphState): Promise<GraphUpdate> {
    const a = s.action!;
    const tool = toolName(a);
    const args = a.name === "local" ? { ...a.content } : { query: a.content, kind: tool };
    const seq = s.calls.length + 1;
    const start = Date.now();
    emit({ type: "tool_start", seq, tool, args, turn: s.steps, ms: 0 });
    const ws = new Workspace(s.results);
    let result: string;
    let ok = true;
    let step: EnvStepResult | undefined;
    if (a.name === "local") {
      try {
        result = ws.run(a.content);
      } catch (e) {
        ok = false;
        result = e instanceof Error ? e.message : "Tool failed";
      }
    } else if (a.name === "execute") {
      step = await env.step(a);
      ok = step.info.end_reason?.source !== "agent";
      result = step.rows ? ws.save(step.rows) : step.observation;
    } else throw Error("respond is handled by the respond node");
    const ms = Date.now() - start;
    emit({ type: "tool_end", seq, tool, turn: s.steps, ms, ok, preview: result.slice(0, 800) });
    const done = step?.done ?? false;
    const observation = a.name === "execute" ? `Salesforce instance output: ${result}` : `${tool} result: ${result}`;
    return {
      messages: done ? [] : [{ role: "user", content: observation }],
      calls: [{ seq, tool, args, turn: s.steps, ms, ok, result: result.slice(0, 24000) }],
      results: ws.added,
      ...(step && { end: step.info.end_reason ?? null, done, reward: step.reward, userTurn: step.current_user_turn }),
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
