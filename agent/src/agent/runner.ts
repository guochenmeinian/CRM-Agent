import { ResultStore } from "./tools/store.js";
/**
 * Runs one episode: open the upstream environment, run the graph, map the final state to a HarnessResult.
 *
 * With a `thread` and a checkpointer, state is saved after every node and follow-ups continue from it.
 */
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { coreDefinitions } from "./tools/core.js";
import { CORE, BASELINE, type HarnessResult, type HarnessRunner } from "../harness/types.js";
import { openaiChat, type ChatFn } from "../llm.js";
import { openCrmEnvironment, type EnvOpened, type Message, type OpenEnv } from "../sandbox/crm/environment.js";
import { buildGraph, type GraphState } from "./graph.js";
import { agentMessages, INVALID_ACTION, loadCatalog, openingMessages } from "./prompts.js";

export interface RunnerDeps {
  chat?: ChatFn;
  openEnv?: OpenEnv;
  maxTurns?: number;
  maxUserTurns?: number;
  checkpointer?: BaseCheckpointSaver;
  resultStore?: ResultStore;
}

/** Throw when agent/prompts renders different text from the pinned upstream ChatAgent for this episode. */
function assertBaseline(ours: Message[], upstream: EnvOpened["upstream"]) {
  const a = JSON.stringify(ours);
  const b = JSON.stringify(upstream.messages);
  if (a !== b) {
    let i = 0;
    while (a[i] === b[i]) i++;
    throw Error(`Prompt drift: agent/prompts differs from upstream ChatAgent near ${JSON.stringify(b.slice(Math.max(0, i - 40), i + 40))}`);
  }
  if (INVALID_ACTION !== upstream.rule) throw Error("Prompt drift: baseline/invalid-action.md differs from upstream");
}

const volatileStores = new WeakMap<BaseCheckpointSaver, ResultStore>();

export function makeRunner(deps: RunnerDeps = {}): HarnessRunner {
  return async (task, model, dir, timeoutMs, params, emit) => {
    if (params.harness !== CORE && params.harness !== BASELINE) throw Error("Unsupported harness");
    const env = (deps.openEnv ?? openCrmEnvironment)({ timeoutMs });
    const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(params.signal ? [params.signal] : [])]);
    // Closing the environment also ends a Salesforce call that is still in flight.
    const stop = () => void env.close();
    params.signal?.addEventListener("abort", stop, { once: true });
    const core = params.harness === CORE;
    const catalog = core ? loadCatalog(dir, task.org_type) : undefined;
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
      });
      const maxSteps = ep.max_turns * (ep.interactive ? (deps.maxUserTurns ?? 10) + 1 : 1);
      const checkpointer = params.thread ? deps.checkpointer : undefined;
      const store = checkpointer ? deps.resultStore ?? volatileStores.get(checkpointer) ?? new ResultStore() : new ResultStore();
      if (checkpointer && !deps.resultStore) volatileStores.set(checkpointer, store);
      const graph = buildGraph({
        store, thread: params.thread ?? "local",
        ep, env, emit, model, signal, maxSteps,
        tools: core ? coreDefinitions(ep.tools, ep.free) : undefined,
        coreCatalog: catalog,
        stream: params.stream,
        chat: deps.chat ?? openaiChat,
      }).compile({ checkpointer });
      const config = {
        signal,
        recursionLimit: maxSteps * 3 + 5, // agent → guard → tools per step
        ...(checkpointer && { configurable: { thread_id: params.thread } }),
      };

      const before: Partial<GraphState> = checkpointer ? (await graph.getState(config)).values : {};
      const resumed = Boolean(before.messages?.length);
      const episode = {
        schema: ep.schema,
        query: ep.query,
        metadata: ep.metadata,
        interactive: ep.interactive,
        agentType: ep.agent_type,
        privacyAware: Boolean(params.privacyAwarePrompt),
        evalMode: params.evalMode ?? "aided",
        model: model.id,
      };
      const opening = catalog ? agentMessages({ ...episode, catalog, core, free: ep.free }) : openingMessages(episode);
      if (!catalog) assertBaseline(opening, ep.upstream);
      const state: GraphState = await graph.invoke(
        {
          messages: resumed ? [{ role: "user", content: params.instruction ?? "" }] : opening,
          action: null,
          currentDataset: null,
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
        agent_info: {
          end_reason: end,
          num_turns: [state.userTurn, state.turn + 1],
        },
      };
    } finally {
      params.signal?.removeEventListener("abort", stop);
      await env.close();
    }
  };
}
