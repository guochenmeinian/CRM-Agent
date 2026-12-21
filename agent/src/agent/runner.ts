/**
 * Runs one episode: open the upstream environment, run the graph, map the final state to a HarnessResult.
 *
 * With a `thread` and a checkpointer, the graph state is saved after every node under that thread id. A follow-up
 * message on the same thread restores the whole conversation (official prompt, earlier queries and answers) and
 * continues it, instead of replaying history from the run records.
 */
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import type { HarnessResult, HarnessRunner } from "../harness/types.js";
import { openaiChat, type ChatFn } from "../llm.js";
import { openCrmEnvironment, type Message, type OpenEnv } from "../sandbox/crm/environment.js";
import { buildGraph, type GraphState } from "./graph.js";
import { EXTENSIONS_PROMPT } from "./extensions.js";

export interface RunnerDeps {
  chat?: ChatFn;
  openEnv?: OpenEnv;
  maxTurns?: number;
  maxUserTurns?: number;
  checkpointer?: BaseCheckpointSaver;
}

/** Add the extensions block to the system prompt (or to the merged first message for no-system models). */
const withExtensions = (messages: Message[]) =>
  messages.map((m, i) => (i === 0 ? { ...m, content: m.content + "\n" + EXTENSIONS_PROMPT } : m));

export function makeReactRunner(deps: RunnerDeps = {}): HarnessRunner {
  return async (task, model, dir, timeoutMs, params, emit) => {
    const env = (deps.openEnv ?? openCrmEnvironment)({ timeoutMs });
    const signal = AbortSignal.timeout(timeoutMs);
    const extensions = Boolean(params.extensions);
    try {
      const ep = await env.open({
        dir,
        org_type: task.org_type,
        interactive: task.interactive,
        idx: task.idx,
        eval_mode: params.evalMode ?? "aided",
        privacy_aware_prompt: Boolean(params.privacyAwarePrompt),
        model: model.id,
        key: model.apiKey,
        base: model.baseUrl,
        instruction: params.instruction ?? "",
        max_turns: deps.maxTurns,
        max_user_turns: deps.maxUserTurns,
        rows: extensions,
      });
      const maxSteps = ep.max_turns * (ep.interactive ? (deps.maxUserTurns ?? 10) + 1 : 1);
      const checkpointer = params.thread ? deps.checkpointer : undefined;
      const graph = buildGraph({ ep, env, emit, model, signal, extensions, maxSteps, chat: deps.chat ?? openaiChat }).compile({
        checkpointer,
      });
      const config = {
        signal,
        recursionLimit: maxSteps * 3 + 5, // agent → guard → tools per step
        ...(checkpointer && { configurable: { thread_id: params.thread } }),
      };

      const before: Partial<GraphState> = checkpointer ? (await graph.getState(config)).values : {};
      const resumed = Boolean(before.messages?.length);
      const opening = extensions ? withExtensions(ep.messages) : ep.messages;
      const state: GraphState = await graph.invoke(
        {
          messages: resumed ? [{ role: "user", content: params.instruction ?? "" }] : opening,
          action: null,
          turn: 0,
          steps: 0,
          end: null,
          done: false,
          reward: 0,
        },
        config,
      );

      const fresh = <T>(all: T[], old?: T[]) => all.slice(old?.length ?? 0);
      const end = state.end;
      const submitted = state.done && end?.message === "Submit action" && state.action?.name === "respond";
      return {
        task_id: ep.idx,
        task_type: ep.task_type,
        gt_answer: ep.gt_answer,
        answer: submitted ? String(state.action!.content) : "",
        parsed_answer: end?.parsed_answer ?? null,
        error: submitted ? "" : (end?.message ?? "Max turns reached"),
        reward: state.reward as HarnessResult["reward"],
        calls: fresh(state.calls, before.calls),
        usage: fresh(state.usage, before.usage),
        prompt: resumed ? "" : (opening.find((m) => m.role === "system")?.content ?? ""),
        traj: fresh(state.messages, before.messages),
        agent_info: { end_reason: end, num_turns: [state.userTurn, state.turn + 1] },
      };
    } finally {
      await env.close();
    }
  };
}

export const runAgent = makeReactRunner();
