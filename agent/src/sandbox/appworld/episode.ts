/**
 * 一道 AppWorld 题：借一个环境服务 → 载入题目 → 执行 agent 写的代码 → 判分 → 释放。
 *
 * 这是沙盒层和 agent 之间唯一的接口：harness 只拿到 callTool，不知道背后是哪个服务。
 * 交卷有两条路：官方 agent 在代码里调 apis.supervisor.complete_task(...)（每次执行后查一下，交了就结束）；
 * 我们的执行 agent 在最后的回复里给出答案，跑完后由 submit() 写进去（评测适配器），判分一样。
 */
import type { AppWorldTask } from "./tasks.js";
import { AppWorldClient, FAILED, type Evaluation, type TableChange, type TaskBrief } from "./client.js";
import type { EnvPool } from "./pool.js";
import type { Check, Emit, ToolCall, ToolResult } from "../types.js";

/** 单次执行结果存进记录的上限。只截记录，模型看到的是完整输出。 */
export const MAX_RESULT_CHARS = 12000;

export const EXECUTE = "execute";

export function toChecks(ev: Evaluation): Check[] {
  return [
    ...ev.passes.map((p) => ({ name: p.requirement.trim(), passed: true })),
    ...ev.failures.map((f) => ({ name: f.requirement.trim(), passed: false, ...(f.trace ? { detail: f.trace } : {}) })),
  ];
}

export class AppWorldEpisode {
  client: AppWorldClient | null = null;
  brief: TaskBrief | null = null;
  readonly calls: ToolCall[] = [];
  checks: Check[] = [];
  evaluation: Evaluation | null = null;
  completed = false;
  /** 这一轮里交了卷 */
  handedIn = false;
  /** 交卷时 complete_task(answer=...) 交的答案；不是问答题就是空 */
  answer = "";
  emit: Emit | null = null;
  readonly started = Date.now();
  private seq = 0;
  /** 代码执行排队：plan 的几个子 agent 同时跑时，同一个 IPython 一次只执行一段 */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly task: AppWorldTask, private readonly pool: EnvPool, readonly id: string) {}

  get elapsedMs(): number { return Date.now() - this.started; }

  notify(event: Record<string, unknown>): void {
    try {
      this.emit?.({ run_id: this.id, ms: this.elapsedMs, ...event });
    } catch { /* 前端断开不影响运行 */ }
  }

  /** opts 原样传给 /initialize（例如 raise_on_failure） */
  async setup(opts: Record<string, unknown> = {}): Promise<TaskBrief> {
    this.notify({ type: "status", stage: "acquire" });
    this.client = await this.pool.acquire();
    this.notify({ type: "status", stage: "initialize", env: this.client.url });
    this.brief = await this.client.initialize(this.task.task_id, `oa-${this.id}`, opts);
    this.notify({ type: "status", stage: "ready" });
    return this.brief;
  }

  /**
   * 多轮对话：开新一轮前，把之前几轮执行过的代码按顺序在这个新世界里静默重放一遍。
   * 时间冻结、随机种子固定，重放出来的数据和 IPython 里的变量和上一轮结束时一样。不记录，不推给前端。
   */
  async replay(codes: string[]): Promise<void> {
    if (!codes.length) return;
    this.notify({ type: "status", stage: "replay", count: codes.length });
    for (const code of codes) await this.client!.execute(this.task.task_id, code);
  }

  /**
   * 对话：把环境里的当前任务换成用户这一轮说的话，并清掉交卷状态。
   * AppWorld 的 show_active_task / complete_task 读写的就是这一行；不换的话，模型一查会看到借来的那道题。
   */
  async retask(instruction: string): Promise<void> {
    await this.client!.setTask(this.task.task_id, instruction);
    this.completed = false;
    this.handedIn = false;
  }

  /** 执行错误不抛，交给模型看到（ok = false）；连不上服务才抛。输出原样交回（官方不截断、不改写，空代码也照样执行） */
  async callTool(name: string, args: Record<string, unknown>, turn = 0): Promise<ToolResult> {
    const seq = ++this.seq;
    this.notify({ type: "tool_start", seq, tool: name, args, turn });
    const t0 = Date.now();
    let result: ToolResult;
    if (name !== EXECUTE) result = { ok: false, text: `unknown tool: ${name}` };
    else {
      const code = typeof args.code === "string" ? args.code : "";
      const run = this.queue.then(() => this.client!.execute(this.task.task_id, code));
      this.queue = run.catch(() => undefined);
      const out = await run;
      const ok = !out.startsWith(FAILED);
      this.completed = await this.client!.completed(this.task.task_id);
      // 交卷了就结束这一轮（对话每一轮开始时都清掉了交卷状态，所以这里就是这一轮交的）
      if (this.completed) this.handedIn = true;
      result = { ok, text: out, ...(this.handedIn ? { terminate: true } : {}) };
    }
    const ms = Date.now() - t0;
    this.calls.push({ seq, turn, tool: name, args, ok: result.ok, ms, result: result.text.slice(0, MAX_RESULT_CHARS) });
    this.notify({ type: "tool_end", seq, tool: name, ok: result.ok, ms, turn, preview: result.text.slice(0, 300),
      ...(this.handedIn ? { completed: true } : {}) });
    return result;
  }

  async evaluate(): Promise<Check[]> {
    this.notify({ type: "status", stage: "evaluate" });
    this.evaluation = await this.client!.evaluate(this.task.task_id);
    this.checks = toChecks(this.evaluation);
    this.notify({ type: "verify", checks: this.checks, passed: this.passed });
    if (this.handedIn) this.answer = await this.readAnswer();
    return this.checks;
  }

  /** 这一轮把世界改成了什么样（只读）。镜像没有这个接口时返回空，不影响别的 */
  async readChanges(): Promise<TableChange[]> {
    return this.client!.changes(this.task.task_id, 200).catch(() => []);   // 每张表最多带回 200 行，数据页够看
  }

  /** 评测适配器：agent 在回复里给出的答案写进当前任务（等同于它自己调 complete_task）。已经自己交过卷就不覆盖 */
  async submit(answer: unknown, status: "success" | "fail" = "success"): Promise<void> {
    if (this.handedIn) return;
    await this.client!.submit(this.task.task_id, answer, status);
    this.completed = true;
    this.handedIn = true;
  }

  /** 读交卷时交的答案（只读 supervisor 的任务记录，不改库）。判分的题在判完分之后才读，不影响分数 */
  async readAnswer(): Promise<string> {
    const out = await this.client!.execute(this.task.task_id,
      'import json\n_a = apis.supervisor.show_active_task().get("answer")\nprint("" if _a is None else (_a if isinstance(_a, str) else json.dumps(_a)))')
      .catch(() => "");
    const text = out.trim();
    return text.startsWith(FAILED) || text === "Execution successful." || text === "null" ? "" : text;
  }

  get passed(): boolean {
    return !!this.evaluation?.success;
  }

  async teardown(): Promise<void> {
    const c = this.client;
    if (!c) return;
    this.client = null;
    await c.close(this.task.task_id).catch(() => undefined);
    this.pool.release(c);
  }
}
