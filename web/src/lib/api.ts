/* 后端接口（经 next.config 的 /api 代理；流式接口走 app/api/v1 下自己的代理，见 lib/sse-proxy.ts）。 */

export type ModelOption = { id: string; label: string; provider: string; vendor: string; default: boolean };

export type Split = "train" | "dev" | "test_normal" | "test_challenge";
export const SPLITS: Split[] = ["dev", "train", "test_normal", "test_challenge"];
export const SPLIT_LABEL: Record<Split, string> = { train: "训练集", dev: "验证集", test_normal: "测试集", test_challenge: "高难度测试集" };

export type Supervisor = { first_name: string; last_name: string; email: string; phone_number: string };
export type LastRun = { run_id: string; passed: boolean; checks_passed: number; checks_total: number; model: string };
export type TaskRow = {
  task_id: string; split: Split; instruction: string; difficulty: number | null; apps: string[]; last_run: LastRun | null;
  person: string;   // 主角的邮箱
};
/** 题库里出现过的人；home 是自由提问用的世界（题号） */
export type Person = Supervisor & { tasks: number; home: string };
export type TaskDetail = {
  task_id: string; split: Split; instruction: string; supervisor: Supervisor; datetime: string;
  difficulty?: number; apps?: string[]; num_api_calls?: number;
  expected_answer?: unknown;   // 标准答案：问答题是一个值，操作题是 null
  expected_first?: string[];   // 断言是“应为 == 实际”顺序的测试
};

/** 一条单元测试；detail 是没通过时的 traceback */
export type Check = { name: string; passed: boolean; detail?: string };
/** 一次代码执行 */
export type Call = { seq: number; turn: number; tool: string; args: { code?: string } & Record<string, unknown>; ok: boolean; ms: number; result: string };
export type Usage = { prompt: number; cache_read: number; output: number };
export type TranscriptItem = { role: string; text?: string; toolCalls?: { name: string; args: unknown }[]; toolName?: string; isError?: boolean;
  agent?: string; sub?: string; task?: number };
export type TaskOutcome = { instruction: string; output: string; message: string; steps: number; error: string };

export type RunSummary = {
  run_id: string; task_id: string; scenario: string; split: Split; difficulty: number | null; model: string;
  passed: boolean; completed: boolean; checks_passed: number; checks_total: number;
  tool_calls: number; tool_errors: number; steps: number; ms: number;
  tokens: Usage | null; cost: number | null; error: string; tag: string; created_at: string;
  free?: boolean | null; instruction?: string | null;   // free：自己写的指令，没有测试
  thread?: string | null; parent?: string | null;       // 多轮：thread 是第一轮的 run_id
};
export type Row = Record<string, unknown>;
/** 这道题在共用底库上放的场景数据，一张表一项 */
export type SeedTable = {
  table: string; inserted: number; updated: number; deleted: number;
  rows: Row[]; edits: Array<{ op: "update" | "delete"; id: unknown; set?: Row }>;
};
/** 跑完之后这张表和开始时比的改动（环境服务按判分同一套比对算的） */
export type TableChange = {
  model: string; counts: { added: number; updated: number; removed: number };
  added: Row[]; updated: Array<{ id: number; fields: string[]; before: Row; after: Row }>; removed: Row[];
};
export type RunRecord = RunSummary & {
  instruction: string; answer: string; checks: Check[]; calls: Call[];
  usage?: Usage[]; transcript?: TranscriptItem[]; prompt?: string; system_prompt?: string;
  agent?: string; executor?: string; trace_id?: string; message?: string; tasks?: TaskOutcome[];
  changes?: TableChange[];
};
export type EnvStatus = { url: string; ok: boolean };

export type RunEvent =
  | { type: "status"; stage: string; env?: string; ms: number }
  | { type: "step_start"; step: number }
  | { type: "text"; step: number; delta: string }
  | { type: "step_end"; step: number; toolCalls: string[]; usage: Usage | null }
  | { type: "tool_start"; seq: number; tool: string; args: Call["args"]; turn: number; ms: number }
  | { type: "tool_end"; seq: number; tool: string; ok: boolean; ms: number; turn: number; preview: string; completed?: boolean }
  | { type: "verify"; checks: Check[]; passed: boolean }
  | { type: "error"; message: string }
  | { type: "result"; record: RunSummary & { answer: string } };

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`/api/v1${path}`, { cache: "no-store" });
  if (!r.ok) throw new Error(await errorText(r));
  return (await r.json()).data as T;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/v1${path}`, {
    method, headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await errorText(r));
  return (await r.json()).data as T;
}

async function errorText(r: Response): Promise<string> {
  const text = await r.text();
  try { return JSON.parse(text).detail ?? `${r.status}`; } catch { return text || `${r.status}`; }
}

export async function listModels(): Promise<{ models: ModelOption[]; default: string }> {
  const models = await get<ModelOption[]>("/models");
  return { models, default: models.find(m => m.default)?.id ?? models[0]?.id ?? "" };
}

export const listTasks = (split = "") => get<{ splits: Split[]; tasks: TaskRow[] }>(`/tasks${split ? `?split=${split}` : ""}`);
export const getTask = (id: string) => get<TaskDetail>(`/tasks/${encodeURIComponent(id)}`);
export const getSeed = (id: string) => get<SeedTable[]>(`/tasks/${encodeURIComponent(id)}/seed`);
/** 底库里每个应用的表和行数 */
export type DbApp = { app: string; tables: { table: string; rows: number }[] };
/** 一行在题目世界里的来历：题目放进来的、改过的、删掉的 */
export type SeedMark = { op: "added" | "updated" | "removed"; fields?: string[] };
export type DbPage = { table: string; columns: string[]; total: number; offset: number; rows: Row[]; marks: Record<string, SeedMark> };
export const getDb = () => get<DbApp[]>("/db");
export const getDbTable = (q: { table: string; task?: string; offset?: number; limit?: number; q?: string; around?: number }) =>
  get<DbPage>(`/db/table?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]))}`);
export const listRuns = (taskId: string) => get<RunSummary[]>(`/runs?task_id=${encodeURIComponent(taskId)}&limit=20`);
/** 在对话里跑过的（不含批量评测） */
export const listRecent = () => get<RunSummary[]>("/runs?tag=ui&limit=100");
export const getRun = (id: string) => get<RunRecord>(`/runs/${encodeURIComponent(id)}`);
/** 这次运行所在的整段对话，按先后 */
export const getThread = (id: string) => get<RunRecord[]>(`/threads/${encodeURIComponent(id)}`);
export const listPeople = () => get<Person[]>("/people");
/** 一个人的完整资料；卡号只有后四位，不含密码；ids 是他在各应用里的用户 id */
export type Profile = Person & {
  sex: string; birthday: string;
  addresses: { name: string; line: string }[];
  cards: { name: string; last4: string; expiry: string }[];
  accounts: string[];
  ids: { app: string; id: number }[];
};
export const getPerson = (email: string) => get<Profile>(`/people/${encodeURIComponent(email)}`);
/** 删一段对话（给哪一轮的 id 都行） */
export const deleteThread = (id: string) => send<{ deleted: number }>("DELETE", `/threads/${encodeURIComponent(id)}`);
export const deleteThreads = (ids: string[]) => send<{ deleted: number }>("POST", "/threads/delete", { ids });
export const envStatus = () => get<EnvStatus[]>("/env/status");
/** Langfuse 会话页前缀；没开追踪是 null */
export const getObs = () => get<{ sessions: string | null; project: string | null }>("/obs");

/** POST 一个流式接口，逐条回调 data: 事件；signal 中止只断开连接，后端那道题照样跑完并保存。 */
async function streamPost<E>(path: string, body: unknown, onEvent: (e: E) => void, signal?: AbortSignal) {
  const r = await fetch(`/api/v1${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal, body: JSON.stringify(body),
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
      try { onEvent(JSON.parse(data)); } catch { /* 跳过坏行 */ }
    }
  }
}

/** 跑一轮：instruction 和原题不同就是在这道题的世界里自由提问，不判分；parent 是接着哪次运行往下说 */
export const streamRun = (q: { taskId: string; instruction?: string; parent?: string; agent?: string }, model: string, onEvent: (e: RunEvent) => void, signal?: AbortSignal) =>
  streamPost<RunEvent>("/runs/stream", { task_id: q.taskId, model: model || undefined, instruction: q.instruction, parent: q.parent, agent: q.agent }, onEvent, signal);

/* ---------------------------------------------------------------- 评测批次 */

export type BatchTask = { passed: boolean; run_id: string; error: boolean; checks: string; steps: number; completed: boolean };
export type Batch = {
  tag: string; model: string; agent: string | null; split: Split | null; sample: number | null; created_at: string;
  n: number; tgc: number; sgc: number; check_rate: number; completed_rate: number;
  by_difficulty: Record<string, { n: number; tgc: number }>;
  avg_steps: number; avg_seconds: number; avg_prompt: number;
  cost: number | null; run_errors: number; wall_seconds: number | null;
  status: "running" | "done" | "stopped"; total: number;   // running 时 n 是已经跑完的题数
  tasks: Record<string, BatchTask>;
};
export type Batches = { splits: Record<Split, number>; envs: number; batches: Batch[] };
export const getBatches = () => get<Batches>("/batches");
/** 执行 agent 的变体（agent/src/harness/agents/index.ts），第一个是默认 */
export const AGENTS = ["react", "plan", "official"] as const;
export type AgentId = (typeof AGENTS)[number];
export const AGENT_LABEL: Record<AgentId, string> = { react: "ReAct", plan: "Plan", official: "AppWorld ReAct" };
/** 记录里的变体名 → 显示名；早先的批次没记变体，跑的是官方 ReAct；已经去掉的变体（如 react+reflect）原样显示 */
export const agentLabel = (a?: string | null) => AGENT_LABEL[(a ?? "official") as AgentId] ?? a ?? "";
export const startBatch = (b: { model: string; split: Split; sample: number; agent: string }) =>
  send<{ tag: string }>("POST", "/batches", { ...b, model: b.model || undefined });
