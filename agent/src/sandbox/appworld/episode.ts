/**
 * 一道 AppWorld 题：借一个环境服务 → 载入题目 → 执行 agent 写的代码 → 判分 → 释放。
 *
 * 这是沙盒层和 agent 之间唯一的接口：harness 只拿到工具定义和 callTool，不知道背后是哪个服务。
 * agent 在代码里调用 apis.supervisor.complete_task(...) 交卷；每次执行后查一下是否已交卷，交了就结束这一轮。
 */
import type { AppWorldTask } from "./tasks.js";
import { AppWorldClient, FAILED, type Evaluation, type TableChange, type TaskBrief } from "./client.js";
import type { EnvPool } from "./pool.js";
import type { CallActor, Check, Emit, ToolCall, ToolResult, ToolSpec } from "../types.js";

/** 单次执行结果存进记录的上限。只截记录，模型看到的长度由 context.ts 控制。 */
export const MAX_RESULT_CHARS = 12000;

export const EXECUTE = "execute";

export const EXECUTE_SPEC: ToolSpec = {
  name: EXECUTE,
  description: "Run Python code in a persistent IPython shell. Variables persist between calls. "
    + "The `apis` object calls the apps (for example apis.spotify.login(...)). Only printed output is returned.",
  parameters: {
    type: "object",
    properties: { code: { type: "string", description: "Python code to run." } },
    required: ["code"],
  },
  parallel: false,
};

const by = (a?: CallActor) => (a ? { agent: a.agent, delegation: a.id } : {});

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
  /** 交卷时 complete_task(answer=...) 交的答案；不是问答题就是空 */
  answer = "";
  emit: Emit | null = null;
  readonly started = Date.now();
  private seq = 0;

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
    this.notify({ type: "status", stage: "ready", tools: [EXECUTE] });
    return this.brief;
  }

  toolSpecs(): ToolSpec[] { return [EXECUTE_SPEC]; }

  /** 执行错误不抛，交给模型看到（ok = false）；连不上服务才抛 */
  async callTool(name: string, args: Record<string, unknown>, turn = 0, actor?: CallActor): Promise<ToolResult> {
    const seq = ++this.seq;
    const who = by(actor);
    this.notify({ type: "tool_start", seq, tool: name, args, turn, ...who });
    const t0 = Date.now();
    let result: ToolResult;
    if (name !== EXECUTE) result = { ok: false, text: `unknown tool: ${name}` };
    else if (typeof args.code !== "string" || !args.code.trim()) result = { ok: false, text: "code is empty" };
    else {
      const out = await this.client!.execute(this.task.task_id, args.code);
      this.completed = await this.client!.completed(this.task.task_id);
      result = { ok: !out.startsWith(FAILED), text: out.trim() || "(no output)", ...(this.completed ? { terminate: true } : {}) };
    }
    const ms = Date.now() - t0;
    this.calls.push({ seq, turn, tool: name, args, ok: result.ok, ms, result: result.text.slice(0, MAX_RESULT_CHARS), ...who });
    this.notify({ type: "tool_end", seq, tool: name, ok: result.ok, ms, turn, preview: result.text.slice(0, 300),
      ...(this.completed ? { completed: true } : {}), ...who });
    return result;
  }

  /** 被 harness 拦下、没发到沙盒的调用：照样记一条失败的调用 */
  reject(name: string, args: Record<string, unknown>, turn: number, reason: string, actor?: CallActor): void {
    const seq = ++this.seq;
    const who = by(actor);
    this.notify({ type: "tool_start", seq, tool: name, args, turn, ...who });
    this.calls.push({ seq, turn, tool: name, args, ok: false, ms: 0, result: reason.slice(0, MAX_RESULT_CHARS), rejected: true, ...who });
    this.notify({ type: "tool_end", seq, tool: name, ok: false, ms: 0, turn, preview: reason.slice(0, 300), ...who });
  }

  async evaluate(): Promise<Check[]> {
    this.notify({ type: "status", stage: "evaluate" });
    this.evaluation = await this.client!.evaluate(this.task.task_id);
    this.checks = toChecks(this.evaluation);
    this.notify({ type: "verify", checks: this.checks, passed: this.passed });
    if (this.completed) this.answer = await this.readAnswer();
    return this.checks;
  }

  /** 这一轮把世界改成了什么样（只读）。镜像没有这个接口时返回空，不影响别的 */
  async readChanges(): Promise<TableChange[]> {
    return this.client!.changes(this.task.task_id).catch(() => []);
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
