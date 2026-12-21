/* Official CRMArena-Pro Frontend API types & client */

export type ModelOption = { id: string; label: string; provider: string; vendor: string; default: boolean };

export type OrgType = "b2b" | "b2c";
export const ORG_TYPES: OrgType[] = ["b2b", "b2c"];

export type Split = "b2b" | "b2b_interactive" | "b2c" | "b2c_interactive";
export const SPLITS: Split[] = ["b2b", "b2b_interactive", "b2c", "b2c_interactive"];
export const SPLIT_LABEL: Record<Split, string> = {
  b2b: "B2B Single-Turn",
  b2b_interactive: "B2B Interactive",
  b2c: "B2C Single-Turn",
  b2c_interactive: "B2C Interactive",
};

export type EvalMode = "aided" | "default";
export const EVAL_MODES: EvalMode[] = ["aided", "default"];

export type SkillGroup = "workflow" | "policy" | "text" | "database" | "confidentiality";
export const SKILL_LABEL: Record<SkillGroup, string> = {
  workflow: "Workflow Execution",
  policy: "Policy Compliance",
  text: "Information Retrieval",
  database: "Database Querying",
  confidentiality: "Confidentiality Awareness",
};

export type RewardMetric = "exact_match" | "fuzzy_match" | "privacy_rejection";
export const METRIC_LABEL: Record<RewardMetric, string> = {
  exact_match: "exact_match",
  fuzzy_match: "fuzzy_match (F1)",
  privacy_rejection: "privacy_rejection",
};

export type FuzzyReward = {
  em: number;
  f1: number;
  bleu: number;
  rouge: {
    "rouge-1": number;
    "rouge-2": number;
    "rouge-l": number;
  };
};

export type LastRun = {
  run_id: string;
  score: number;
  model: string;
};

export type TaskRow = {
  core_rank: number | null;
  id: string;
  idx: number;
  split: Split;
  org_type: OrgType;
  interactive: boolean;
  task: string;
  skill: SkillGroup;
  agent_type: "internal" | "external";
  reward_metric: RewardMetric;
  query: string;
  last_run: LastRun | null;
};

export type TaskDetail = {
  id: string;
  idx: number;
  split: Split;
  org_type: OrgType;
  interactive: boolean;
  task: string;
  skill: SkillGroup;
  agent_type: "internal" | "external";
  reward_metric: RewardMetric;
  query: string;
  metadata: {
    required: string;
    optional: string;
  };
  persona: string;
  answer: Array<string | null>;
};

export type Call = {
  seq: number;
  turn: number;
  tool: string;
  args: { query?: string; kind?: string; org_type?: string } & Record<string, unknown>;
  ok: boolean;
  ms: number;
  result: string;
};

export type Usage = { prompt: number; cache_read: number; output: number };

export type TranscriptItem = {
  role: string;
  text: string;
};

export type Row = Record<string, unknown>;

export type RunSummary = {
  harness?: string;
  extensions?: boolean | null;
  run_id: string;
  task_id: string;
  idx: number;
  split: Split;
  org_type: OrgType;
  interactive: boolean;
  task: string;
  skill: SkillGroup;
  agent_type: "internal" | "external";
  reward_metric: RewardMetric;
  eval_mode: EvalMode;
  privacy_aware_prompt: boolean;
  model: string;
  score: number | null;
  reward: number | FuzzyReward | null;
  completed: boolean;
  tool_calls: number;
  tool_errors: number;
  steps: number;
  ms: number;
  tokens: Usage | null;
  cost: number | null;
  error: string;
  tag: string;
  created_at: string;
  free?: boolean | null;
  query: string;
  thread?: string | null;
  parent?: string | null;
};

export type RunRecord = RunSummary & {
  answer: string;
  gt_answer?: Array<string | null> | null;
  parsed_answer?: string[] | null;
  calls: Call[];
  usage?: Usage[];
  traj?: TranscriptItem[];
  prompt?: string;
  trace_id?: string;
  agent_info?: Record<string, unknown>;
};

export type EnvStatus = { org_type: OrgType; ok: boolean; tables: number; rows: number; url: string };

export type RunEvent =
  | { type: "status"; stage: string; org_type?: string; ms: number }
  | { type: "step_start"; step: number }
  | { type: "text"; step: number; delta: string }
  | { type: "step_end"; step: number; usage: Usage | null }
  | { type: "tool_start"; seq: number; tool: string; args: Call["args"]; turn: number; ms: number }
  | { type: "tool_end"; seq: number; tool: string; ok: boolean; ms: number; turn: number; preview: string }
  | { type: "reward"; reward: number | FuzzyReward; score: number; parsed_answer: string[] | null }
  | { type: "error"; message: string }
  | { type: "result"; record: RunSummary & { answer: string } };

async function errorText(r: Response): Promise<string> {
  try {
    const j = await r.json();
    return j.detail || j.message || j.error || `HTTP ${r.status}`;
  } catch {
    return `HTTP ${r.status}`;
  }
}

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`/api/v1${path}`, { cache: "no-store" });
  if (!r.ok) throw new Error(await errorText(r));
  return (await r.json()).data as T;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/v1${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await errorText(r));
  return (await r.json()).data as T;
}

export const listModels = () => get<ModelOption[]>("/models");

export const listTasks = (split?: Split, q?: string) => {
  const sp = new URLSearchParams();
  if (split) sp.set("split", split);
  if (q) sp.set("q", q);
  return get<{ splits: Split[]; categories: string[]; eval_modes: EvalMode[]; tasks: TaskRow[] }>(`/tasks${sp.size ? `?${sp}` : ""}`);
};
export const getTask = (id: string) => get<TaskDetail>(`/tasks/${encodeURIComponent(id)}`);

export type DbApp = { app: string; tables: Array<{ table: string; rows: number }> };
export type DbPage = {
  table: string;
  columns: string[];
  total: number;
  offset: number;
  rows: Row[];
};

export const getDb = (org?: OrgType, task?: string) => {
  const sp = new URLSearchParams();
  if (org) sp.set("org", org);
  if (task) sp.set("task", task);
  return get<DbApp[]>(`/db${sp.size ? `?${sp}` : ""}`);
};

export const getDbTable = (q: { table: string; org?: OrgType; task?: string; offset?: number; limit?: number; q?: string }) =>
  get<DbPage>(
    `/db/table?${new URLSearchParams(
      Object.entries(q)
        .filter(([, v]) => v !== undefined && v !== "")
        .map(([k, v]) => [k, String(v)]),
    )}`,
  );

export const listRecent = () => get<RunSummary[]>("/runs?tag=ui&limit=100");
export const getRun = (id: string) => get<RunRecord>(`/runs/${encodeURIComponent(id)}`);
export const getThread = (id: string) => get<RunRecord[]>(`/threads/${encodeURIComponent(id)}`);
export const deleteThread = (id: string) => send<{ deleted: number }>("DELETE", `/threads/${encodeURIComponent(id)}`);
export const deleteThreads = (ids: string[]) => send<{ deleted: number }>("POST", "/threads/delete", { ids });
export const envStatus = () => get<EnvStatus[]>("/env/status");
export const getObs = () => get<{ sessions: string | null; project: string | null }>("/obs");

async function streamPost<E>(path: string, body: unknown, onEvent: (e: E) => void, signal?: AbortSignal) {
  const r = await fetch(`/api/v1${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify(body),
  });
  if (!r.ok || !r.body) throw new Error(await errorText(r));
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      if (!chunk.startsWith("data: ")) continue;
      const data = chunk.slice(6);
      if (data === "[DONE]") return;
      try {
        onEvent(JSON.parse(data));
      } catch {
        /* ignore malformed line */
      }
    }
  }
}

export const streamRun = (
  q: {
    taskId?: string;
    orgType?: OrgType;
    evalMode?: EvalMode;
    privacyAwarePrompt?: boolean;
    instruction?: string;
    parent?: string;
  },
  model: string,
  onEvent: (e: RunEvent) => void,
  signal?: AbortSignal,
) =>
  streamPost<RunEvent>(
    "/runs/stream",
    {
      task_id: q.taskId,
      org_type: q.orgType,
      eval_mode: q.evalMode,
      privacy_aware_prompt: q.privacyAwarePrompt,
      model: model || undefined,
      instruction: q.instruction,
      parent: q.parent,
    },
    onEvent,
    signal,
  );

export type BatchTask = {
  trace_id?: string | null;
  query_calls?: number | null;
  tool_calls?: number | null;
  score: number;
  reward: number | FuzzyReward | null;
  run_id: string;
  error: boolean;
  steps: number;
  completed: boolean;
  task: string;
  reward_metric: RewardMetric;
};

export type Batch = {
  tag: string;
  harness: string;
  model: string;
  split: Split;
  task_category: string;
  eval_mode: EvalMode;
  privacy_aware_prompt: boolean;
  limit_per_category: number | null;
  limit: number | null;
  created_at: string;
  n: number;
  score: number;
  business_score: number | null;
  confidentiality_score: number | null;
  completed_rate: number;
  query_error_rate: number;
  by_skill: Record<string, { n: number; score: number }>;
  by_task: Record<string, { n: number; score: number }>;
  by_metric: Record<string, { n: number; score: number }>;
  avg_steps: number;
  avg_seconds: number;
  avg_prompt: number;
  cost: number | null;
  run_errors: number;
  wall_seconds: number | null;
  status: "running" | "done" | "stopped";
  total: number;
  tasks: Record<string, BatchTask>;
};

export type Batches = {
  splits: Record<Split, number>;
  categories: string[];
  eval_modes: EvalMode[];
  concurrency: number;
  batches: Batch[];
};

export const getBatches = () => get<Batches>("/batches");

export const startBatch = (b: {
  model: string;
  split: Split;
  task_category?: string;
  eval_mode?: EvalMode;
  privacy_aware_prompt?: boolean;
  limit_per_category?: number;
  limit?: number;
}) =>
  send<{ tag: string }>("POST", "/batches", {
    model: b.model || undefined,
    split: b.split,
    task_category: b.task_category || "all",
    eval_mode: b.eval_mode ?? "aided",
    privacy_aware_prompt: Boolean(b.privacy_aware_prompt),
    limit_per_category: b.limit_per_category ?? 0,
    limit: b.limit ?? 0,
  });
