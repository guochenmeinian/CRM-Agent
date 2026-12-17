/**
 * AppWorld 环境服务（`appworld serve environment`）的 HTTP 客户端。
 *
 * 一个服务进程里只有一个全局的 world：同一时间只能跑一道题，所以并发靠开多个服务（见 pool.ts）。
 * 代码在服务进程里的 IPython 中执行，有状态：前一段代码定义的变量后一段还能用。
 *
 *   initialize   载入一道题：基础库 + 这道题的差异，时间冻结在题目的 datetime
 *   execute      执行一段 Python，返回打印输出；出错时以 "Execution failed. Traceback:" 开头
 *   evaluate     对比开始和现在的库状态，跑这道题的单元测试
 *   save_state / load_state   存档和回滚（复核用）
 *   close        释放这道题
 */
export type Fetch = typeof fetch;

export interface Supervisor { first_name: string; last_name: string; email: string; phone_number: string }

/** initialize 返回的题面 */
export interface TaskBrief { task_id: string; instruction: string; supervisor: Supervisor; datetime: string }

/** evaluate 返回的结果 */
export interface Evaluation {
  success: boolean;
  difficulty?: number;
  num_tests: number;
  passes: Array<{ requirement: string; label?: string }>;
  failures: Array<{ requirement: string; trace?: string; label?: string }>;
}

/** /oa/changes：一张表从开始到现在的改动（我们镜像里加的只读接口，和判分用同一套比对） */
export interface TableChange {
  model: string;
  counts: { added: number; updated: number; removed: number };
  added: Array<Record<string, unknown>>;
  updated: Array<{ id: number; fields: string[]; before: Record<string, unknown>; after: Record<string, unknown> }>;
  removed: Array<Record<string, unknown>>;
}

export class AppWorldError extends Error {}

export const FAILED = "Execution failed.";

export class AppWorldClient {
  constructor(readonly url: string, private readonly http: Fetch = fetch, private readonly timeoutMs = 120_000) {}

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await this.http(`${this.url}${path}`, {
        // 不复用连接：环境服务（uvicorn）5 秒关空闲连接，执行代码时事件循环被占住，关连接会拖到和下一个请求撞上，
        // agent 这边就是 fetch failed (UND_ERR_SOCKET)。本机网络每次新建连接几乎没有开销
        method: "POST", headers: { "content-type": "application/json", connection: "close" }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      // fetch failed 本身不说原因，底层的连接错误（ECONNRESET、ECONNREFUSED、超时…）在 cause 里
      const cause = (e as { cause?: { code?: string; message?: string } })?.cause;
      throw new AppWorldError(`${path}: ${e instanceof Error ? e.message : String(e)}${cause ? ` (${cause.code ?? cause.message})` : ""}`);
    }
    const text = await res.text();
    if (!res.ok) throw new AppWorldError(`${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
    return (JSON.parse(text) as { output: T }).output;
  }

  async health(): Promise<boolean> {
    try {
      const res = await this.http(`${this.url}/`, { signal: AbortSignal.timeout(3000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  initialize(taskId: string, experiment: string, opts: Record<string, unknown> = {}): Promise<TaskBrief> {
    return this.post("/initialize", { task_id: taskId, experiment_name: experiment, ...opts });
  }

  execute(taskId: string, code: string): Promise<string> {
    return this.post("/execute", { task_id: taskId, code });
  }

  completed(taskId: string): Promise<boolean> {
    return this.post("/task_completed", { task_id: taskId });
  }

  /** suppress_errors：测试代码本身报错时记为失败，不让整个请求 500 */
  evaluate(taskId: string): Promise<Evaluation> {
    return this.post("/evaluate", { task_id: taskId, suppress_errors: true });
  }

  changes(taskId: string, limit = 30): Promise<TableChange[]> {
    return this.post("/oa/changes", { task_id: taskId, limit });
  }

  /** 对话用：把这一题的当前任务换成 instruction，并清掉交卷状态（镜像里的 /oa/task） */
  setTask(taskId: string, instruction: string): Promise<unknown> {
    return this.post("/oa/task", { task_id: taskId, instruction });
  }

  /** 评测适配器：把 agent 给出的答案写进当前任务，和 complete_task(answer, status) 一样（镜像里的 /oa/submit） */
  submit(taskId: string, answer: unknown, status: "success" | "fail" = "success"): Promise<unknown> {
    return this.post("/oa/submit", { task_id: taskId, answer: answer ?? null, status });
  }

  saveState(taskId: string, stateId: string): Promise<string> {
    return this.post("/save_state", { task_id: taskId, state_id: stateId });
  }

  loadState(taskId: string, stateId: string): Promise<void> {
    return this.post("/load_state", { task_id: taskId, state_id: stateId });
  }

  close(taskId: string): Promise<void> {
    return this.post("/close", { task_id: taskId });
  }
}
