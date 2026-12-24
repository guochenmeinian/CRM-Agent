import { ResultStore } from "../agent/tools/store.js";
/** Runs one episode with the pi loop. The comparison runner keeps its own tool contracts. */
import { agentMessages, loadCatalog } from "../agent/prompts.js";
import { disabled } from "./features.js";
import { piDefinitions } from "./tools.js";
import type { HarnessResult, HarnessRunner } from "../harness/types.js";
import { openCrmEnvironment, type OpenEnv } from "../sandbox/crm/environment.js";
import { runLoop, type LoopOptions } from "./loop.js";
import type { ThreadStore } from "./threads.js";

export interface PiDeps {
  threads?: ThreadStore;
  resultStore?: ResultStore;
  openEnv?: OpenEnv;
  streamFn?: LoopOptions["streamFn"];
  contextBudget?: number;
  maxTurns?: number;
  maxUserTurns?: number;
}

const volatileStores = new WeakMap<ThreadStore, ResultStore>();

export function makePiRunner(deps: PiDeps = {}): HarnessRunner {
  return async (task, model, dir, timeoutMs, params, emit) => {
    const off = disabled();
    const env = (deps.openEnv ?? openCrmEnvironment)({ timeoutMs });
    const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(params.signal ? [params.signal] : [])]);
    // Closing the environment also ends a Salesforce call that is still in flight.
    const stop = () => void env.close();
    params.signal?.addEventListener("abort", stop, { once: true });
    const catalog = loadCatalog(dir, task.org_type);
    const evalMode = params.evalMode ?? "aided";
    try {
      const ep = await env.open({
        dir,
        org_type: task.org_type,
        interactive: task.interactive,
        idx: task.idx,
        eval_mode: evalMode,
        privacy_aware_prompt: Boolean(params.privacyAwarePrompt),
        model: model.id,
        key: model.apiKey,
        base: model.baseUrl,
        instruction: params.instruction ?? "",
        max_turns: deps.maxTurns,
        max_user_turns: deps.maxUserTurns,
      });
      const threads = params.thread ? deps.threads : undefined;
      const store = threads ? deps.resultStore ?? volatileStores.get(threads) ?? new ResultStore() : new ResultStore();
      if (threads && !deps.resultStore) volatileStores.set(threads, store);
      const saved = await threads?.load(params.thread!);
      const [system, question] = agentMessages({
        schema: ep.schema,
        query: ep.query,
        metadata: ep.metadata,
        interactive: ep.interactive,
        agentType: ep.agent_type,
        privacyAware: Boolean(params.privacyAwarePrompt),
        evalMode,
        model: model.id,
        catalog,
        core: true, pi: true, off,
        free: ep.free,
      });
      const r = await runLoop(
        {
          ep, env, model, emit, signal, store, thread: params.thread ?? "local",
          core: { catalog, tools: piDefinitions(ep.tools, ep.free, off) }, off,
          maxSteps: ep.max_turns * (ep.interactive ? (deps.maxUserTurns ?? 10) + 1 : 1),
          stream: params.stream,
          streamFn: deps.streamFn,
          contextBudget: off === "context" ? 0 : deps.contextBudget,
        },
        { ...saved, system: system.content },
        saved ? (params.instruction ?? "") : question.content,
      );
      await threads?.save(params.thread!, r.thread);

      const submitted = Boolean(r.last?.done) && r.end?.message === "Submit action";
      return {
        task_id: ep.idx,
        task_type: ep.task_type,
        gt_answer: ep.gt_answer,
        answer: submitted ? r.answer : "",
        parsed_answer: r.end?.parsed_answer ?? null,
        error: submitted ? "" : (r.end?.message ?? "Max turns reached"),
        reward: (r.last?.reward ?? 0) as HarnessResult["reward"],
        calls: r.calls,
        usage: r.usage,
        prompt: saved ? "" : system.content,
        traj: r.fresh,
        agent_info: { contextSteps: r.contextSteps, end_reason: r.end, num_turns: [r.last?.current_user_turn ?? 0, r.turn + 1] },
      };
    } finally {
      params.signal?.removeEventListener("abort", stop);
      await env.close();
    }
  };
}
