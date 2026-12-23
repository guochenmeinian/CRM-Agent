export const PI = "crm-pi" as const;
export const CORE = "crm-core" as const;
export const BASELINE = "crmarena-react" as const;
export type Harness = typeof PI | typeof CORE | typeof BASELINE;
export const isHarness = (v: unknown): v is Harness => v === PI || v === CORE || v === BASELINE;

import type { ModelOption, Usage } from "../models.js";
import type { Message } from "../sandbox/crm/environment.js";
import type { CrmTask, EvalMode } from "../sandbox/crm/tasks.js";
import type { Emit, ToolCall } from "../sandbox/types.js";

export interface FuzzyReward {
  em: number;
  f1: number;
  bleu: number;
  rouge: {
    "rouge-1": number;
    "rouge-2": number;
    "rouge-l": number;
  };
}

export interface HarnessResult {
  task_id: number;
  task_type: string;
  gt_answer: Array<string | null> | null;
  parsed_answer: string[] | null;
  answer: string;
  reward: number | FuzzyReward;
  error: string;
  agent_info: Record<string, unknown>;
  calls: ToolCall[];
  usage: Usage[];
  prompt: string;
  traj: Message[];
}

export interface HarnessParams {
  harness: Harness;
  evalMode?: EvalMode;
  privacyAwarePrompt?: boolean;
  /** Free chat: a user instruction instead of the benchmark task (no reward). */
  instruction?: string;
  /** Checkpoint thread: continue this conversation if it exists, else start it. */
  thread?: string;
  /** Emit the reply while it is generated. Used when someone is watching the run. */
  stream?: boolean;
  /** Aborted when the user stops the run. */
  signal?: AbortSignal;
}

export type HarnessRunner = (
  task: CrmTask,
  model: ModelOption,
  crmDir: string,
  timeoutMs: number,
  params: HarnessParams,
  emit: Emit,
) => Promise<HarnessResult>;
