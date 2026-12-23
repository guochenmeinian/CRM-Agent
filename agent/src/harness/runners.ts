import { makeRunner, type RunnerDeps } from "../agent/runner.js";
import { makePiRunner, type PiDeps } from "../pi/runner.js";
import { PI, type HarnessRunner } from "./types.js";

/** Keep the graph for the upstream baseline and explicitly selected historical runs. */
export function makeRunners(deps: RunnerDeps & PiDeps = {}): HarnessRunner {
  const pi = makePiRunner(deps);
  const graph = makeRunner(deps);
  return (task, model, dir, timeout, params, emit) =>
    (params.harness === PI ? pi : graph)(task, model, dir, timeout, params, emit);
}

export const runAgent = makeRunners();
