/**
 * Run record store (shared by single-task runs, batch evaluations, and interactive sessions).
 */
import { stamp, type Db } from "./db.js";

export const SUMMARY_KEYS = [
  "run_id",
  "task_id",
  "idx",
  "split",
  "org_type",
  "interactive",
  "task",
  "skill",
  "agent_type",
  "reward_metric",
  "eval_mode",
  "privacy_aware_prompt",
  "harness",
  "extensions",
  "model",
  "score",
  "reward",
  "completed",
  "tool_calls",
  "query_calls",
  "query_errors",
  "tool_errors",
  "steps",
  "ms",
  "tokens",
  "cost",
  "error",
  "tag",
  "created_at",
  "free",
  "query",
  "thread",
  "parent",
  "trace_id",
] as const;

export const HEX_ID = /^[0-9a-f]{32}$/;

export type RunRecord = Record<string, any> & { run_id: string; task_id: string };

export const summary = (r: RunRecord) => Object.fromEntries(SUMMARY_KEYS.map((k) => [k, r[k] ?? null]));

const ANSWER_KEYS = [
  "answer",
  "gt_answer",
  "parsed_answer",
  "reward",
  "score",
  "error",
  "calls",
  "traj",
  "usage",
  "agent_info",
  "tokens",
  "cost",
  "ms",
  "model",
] as const;

export class RunStore {
  constructor(private readonly db: Db) {}

  async save(r: RunRecord): Promise<void> {
    const at = r.created_at ? stamp(`${String(r.created_at).slice(0, 19)}Z`) : stamp();
    const answer = Object.fromEntries(ANSWER_KEYS.filter((k) => k in r).map((k) => [k, r[k]]));
    await this.db.saveSession(
      {
        id: r.run_id,
        kind: "eval",
        domain: r.split ?? "",
        task_id: r.task_id,
        model: r.model ?? "",
        tag: r.tag || null,
        title: String(r.query ?? "").slice(0, 48),
        turns: 1,
        passed: typeof r.score === "number" ? r.score >= 1 : null,
        created_at: at,
        updated_at: at,
      },
      summary(r),
      { query: r.query ?? "", ...(r.prompt ? { prompt: r.prompt } : {}) },
      [
        { role: "user", text: r.query ?? "", at },
        { role: "assistant", text: r.answer ?? "", ...answer, at },
      ],
    );
  }

  async list(taskId = "", tag = "", limit = 50): Promise<RunRecord[]> {
    const rows = await this.db.listSessions({ kind: "eval", taskId, tag, limit });
    return rows.map((r) => r.summary as RunRecord);
  }

  async latestByTask(tag = ""): Promise<Map<string, RunRecord>> {
    const latest = new Map<string, RunRecord>();
    for (const r of await this.list("", tag, 0)) if (!r.free && !latest.has(r.task_id)) latest.set(r.task_id, r);
    return latest;
  }

  async thread(id: string): Promise<RunRecord[]> {
    const turns = (await this.list("", "", 0)).filter((r) => (r.thread || r.run_id) === id);
    const next = new Map(turns.map((r) => [r.parent ?? "", r]));
    const chain: RunRecord[] = [];
    for (let r = next.get(""); r && chain.length < turns.length; r = next.get(r.run_id)) chain.push(r);
    return (await Promise.all(chain.map((r) => this.get(r.run_id)))).filter((r): r is RunRecord => !!r);
  }

  async deleteThread(id: string): Promise<number> {
    const turns = await this.thread(id);
    for (const r of turns) await this.db.deleteSession(r.run_id);
    return turns.length;
  }

  async get(runId: string): Promise<RunRecord | null> {
    if (!HEX_ID.test(runId)) return null;
    const s = await this.db.getSession(runId);
    if (!s || s.head.kind !== "eval") return null;
    const { role: _r, text: _t, at: _a, ...answer } = s.messages[1] ?? {};
    return {
      ...(s.summary as RunRecord),
      ...s.state,
      ...answer,
      query: s.state.query ?? s.messages[0]?.text ?? "",
    } as RunRecord;
  }
}
