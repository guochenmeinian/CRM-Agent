/**
 * 评测记录：一次评测 = 一个 kind = eval 的 session（store/db.ts），只有一轮：
 *   messages[0] 用户消息（题面 instruction），messages[1] agent 的回答（答案、代码执行记录、transcript、用量、测试结果）
 *   summary     列表和统计用的指标（是否通过、几次调用、token、费用…）
 * 和对话的会话是同一张表、同一种结构，只是 kind 不同。
 */
import { stamp, type Db } from "./db.js";

export const SUMMARY_KEYS = ["run_id", "task_id", "scenario", "split", "difficulty", "model", "passed", "completed",
  "checks_passed", "checks_total", "tool_calls", "tool_errors", "steps", "ms", "tokens", "cost", "error", "tag", "created_at", "free", "instruction"] as const;
export const HEX_ID = /^[0-9a-f]{32}$/;

export type RunRecord = Record<string, any> & { run_id: string; task_id: string };

export const summary = (r: RunRecord) => Object.fromEntries(SUMMARY_KEYS.map((k) => [k, r[k] ?? null]));

/** 一轮里属于“回答”的字段，其余是题目和指标 */
const ANSWER_KEYS = ["answer", "error", "calls", "transcript", "usage", "checks", "changes", "tokens", "cost", "ms", "model"] as const;

export class RunStore {
  constructor(private readonly db: Db) {}

  async save(r: RunRecord): Promise<void> {
    const at = r.created_at ? stamp(`${String(r.created_at).slice(0, 19)}Z`) : stamp();
    const answer = Object.fromEntries(ANSWER_KEYS.filter((k) => k in r).map((k) => [k, r[k]]));
    await this.db.saveSession(
      { id: r.run_id, kind: "eval", domain: r.split ?? "", task_id: r.task_id, model: r.model ?? "",
        tag: r.tag || null, title: String(r.instruction ?? "").slice(0, 40), turns: 1, passed: !!r.passed, created_at: at, updated_at: at },
      summary(r),
      { instruction: r.instruction ?? "", ...(r.system_prompt ? { system_prompt: r.system_prompt } : {}) },
      [{ role: "user", text: r.instruction ?? "", at }, { role: "assistant", text: r.answer ?? "", ...answer, at }],
    );
  }

  /** 最新的在前；limit=0 不限 */
  async list(taskId = "", tag = "", limit = 50): Promise<RunRecord[]> {
    const rows = await this.db.listSessions({ kind: "eval", taskId, tag, limit });
    return rows.map((r) => r.summary as RunRecord);
  }

  async latestByTask(tag = ""): Promise<Map<string, RunRecord>> {
    const latest = new Map<string, RunRecord>();
    for (const r of await this.list("", tag, 0)) if (!latest.has(r.task_id)) latest.set(r.task_id, r);
    return latest;
  }

  async get(runId: string): Promise<RunRecord | null> {
    if (!HEX_ID.test(runId)) return null;
    const s = await this.db.getSession(runId);
    if (!s || s.head.kind !== "eval") return null;
    const { role: _r, text: _t, at: _a, ...answer } = s.messages[1] ?? {};
    return { ...(s.summary as RunRecord), ...s.state, ...answer, instruction: s.state.instruction ?? s.messages[0]?.text ?? "" } as RunRecord;
  }
}
