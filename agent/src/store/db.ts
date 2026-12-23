/**
 * 运行记录与批次（Postgres；没有数据库时用同接口的 MemoryDb）。
 *
 *   sessions    一次运行：头部列用于筛选，summary 是列表要显示的指标，state 是指令和 system prompt
 *   messages    每次运行两条：user 是指令，assistant 是答案、工具调用、轨迹和判分
 *   tool_calls  工具调用逐行拆开，便于用 SQL 统计
 *   batches     每个 tag 一份报告：配置、汇总、逐题结果，排队中的任务存在 report.job
 *
 * 一次保存在一个事务里：头部和 state 覆盖写，消息只追加。
 */
import pg from "pg";

export type Kind = "eval";
export type Message = Record<string, any>;

export interface SessionHead {
  id: string;
  kind: Kind;
  domain: string;
  task_id: string | null;
  model: string;
  tag: string | null;
  title: string;
  turns: number;
  passed: boolean | null;
  created_at: string;
  updated_at: string;
}

export interface Session {
  head: SessionHead;
  summary: Record<string, unknown>;
  state: Record<string, unknown>;
  messages: Message[];
}

export interface SessionQuery { kind: Kind; taskId?: string; tag?: string; limit?: number }

export type BatchConsumer = (report: Record<string, any>) => Promise<void>;

export interface Db {
  consumeNextBatch(consume: BatchConsumer): Promise<boolean>;
  saveSession(head: SessionHead, summary: Record<string, unknown>, state: Record<string, unknown>, messages: Message[]): Promise<void>;
  getSession(id: string): Promise<Session | null>;
  /** 新的在前；limit 0 = 不限。不带 state 和 messages */
  listSessions(q: SessionQuery): Promise<Array<SessionHead & { summary: Record<string, unknown> }>>;
  deleteSession(id: string): Promise<void>;

  saveBatch(tag: string, report: Record<string, unknown>): Promise<void>;
  listBatches(): Promise<Array<Record<string, any>>>;
  close(): Promise<void>;
}

/** 带时区、到秒的时间：2026-12-08T08:35:15+00:00 */
export const stamp = (d: Date | string | number = new Date()) => new Date(d).toISOString().replace(/\.\d{3}Z$/, "+00:00");

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** assistant 消息里的工具调用 → tool_calls 行 */
function callRows(messages: Message[], from: number) {
  const rows: Array<{ seq: number; n: number; c: Record<string, any> }> = [];
  messages.forEach((m, seq) => {
    if (seq < from || m.role !== "assistant") return;
    (m.calls ?? []).forEach((c: Record<string, any>, n: number) => rows.push({ seq, n, c }));
  });
  return rows;
}

// ------------------------------------------------------------------ Postgres
const SCHEMA = `
create table if not exists sessions (
  id text primary key,
  kind text not null,
  domain text not null default '',
  task_id text,
  model text not null default '',
  tag text,
  title text not null default '',
  turns int not null default 0,
  passed boolean,
  summary jsonb not null default '{}',
  state jsonb not null default '{}',
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index if not exists sessions_kind_created on sessions (kind, created_at desc);
create index if not exists sessions_task on sessions (task_id);
create index if not exists sessions_tag on sessions (tag);

create table if not exists messages (
  session_id text not null references sessions (id) on delete cascade,
  seq int not null,
  role text not null,
  body jsonb not null,
  created_at timestamptz not null default now(),
  primary key (session_id, seq)
);

create table if not exists tool_calls (
  session_id text not null references sessions (id) on delete cascade,
  message_seq int not null,
  n int not null,
  tool text not null,
  ok boolean not null,
  ms int not null default 0,
  args jsonb,
  result text,
  primary key (session_id, message_seq, n)
);
create index if not exists tool_calls_tool on tool_calls (tool);

create table if not exists batches (
  tag text primary key,
  report jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists batches_pending on batches (created_at, tag) where report ? 'job';
`;

const HEAD_COLS = "id, kind, domain, task_id, model, tag, title, turns, passed, created_at, updated_at";

function headOf(r: Record<string, any>): SessionHead {
  return { id: r.id, kind: r.kind, domain: r.domain, task_id: r.task_id, model: r.model, tag: r.tag,
    title: r.title, turns: r.turns, passed: r.passed, created_at: stamp(r.created_at), updated_at: stamp(r.updated_at) };
}

export class PgDb implements Db {
  private readonly pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, max: 10 }); }

  /** 建表（幂等），连不上就抛错 */
  async init(): Promise<this> {
    await this.pool.query(SCHEMA);
    return this;
  }

  async saveSession(head: SessionHead, summary: Record<string, unknown>, state: Record<string, unknown>, messages: Message[]) {
    const c = await this.pool.connect();
    try {
      await c.query("begin");
      await c.query(
        `insert into sessions (${HEAD_COLS}, summary, state) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         on conflict (id) do update set domain = excluded.domain, task_id = excluded.task_id, model = excluded.model,
           tag = excluded.tag, title = excluded.title, turns = excluded.turns, passed = excluded.passed,
           summary = excluded.summary, state = excluded.state, updated_at = excluded.updated_at`,
        [head.id, head.kind, head.domain, head.task_id, head.model, head.tag, head.title, head.turns, head.passed,
          head.created_at, head.updated_at, JSON.stringify(summary), JSON.stringify(state)]);
      // 消息只追加：库里已有 n 条，就从第 n 条开始写
      const { rows } = await c.query("select count(*)::int as n from messages where session_id = $1", [head.id]);
      const from = rows[0].n as number;
      for (let seq = from; seq < messages.length; seq++) {
        const m = messages[seq];
        await c.query("insert into messages (session_id, seq, role, body, created_at) values ($1,$2,$3,$4,$5)",
          [head.id, seq, m.role ?? "", JSON.stringify(m), m.at ?? head.updated_at]);
      }
      for (const { seq, n, c: call } of callRows(messages, from)) {
        await c.query(`insert into tool_calls (session_id, message_seq, n, tool, ok, ms, args, result)
          values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [head.id, seq, n, call.tool, !!call.ok, Math.round(call.ms ?? 0),
            JSON.stringify(call.args ?? {}), call.result ?? null]);
      }
      await c.query("commit");
    } catch (e) {
      await c.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  async getSession(id: string): Promise<Session | null> {
    const s = await this.pool.query(`select ${HEAD_COLS}, summary, state from sessions where id = $1`, [id]);
    if (!s.rows.length) return null;
    const m = await this.pool.query("select body from messages where session_id = $1 order by seq", [id]);
    return { head: headOf(s.rows[0]), summary: s.rows[0].summary, state: s.rows[0].state, messages: m.rows.map((r) => r.body) };
  }

  async listSessions(q: SessionQuery) {
    const where = ["kind = $1"];
    const args: unknown[] = [q.kind];
    if (q.taskId) { args.push(q.taskId); where.push(`task_id = $${args.length}`); }
    if (q.tag) { args.push(q.tag); where.push(`tag = $${args.length}`); }
    const limit = q.limit ? ` limit ${Math.max(1, Math.floor(q.limit))}` : "";
    const { rows } = await this.pool.query(
      `select ${HEAD_COLS}, summary from sessions where ${where.join(" and ")} order by created_at desc, id${limit}`, args);
    return rows.map((r) => ({ ...headOf(r), summary: r.summary }));
  }

  async deleteSession(id: string) { await this.pool.query("delete from sessions where id = $1", [id]); }

  // One web batch at a time across API replicas. Keep a session lock, never a
  // transaction, open during inference. A crashed process loses the lock.
  async consumeNextBatch(consume: BatchConsumer) {
    const c = await this.pool.connect();
    let locked = false;
    try {
      const { rows } = await c.query("select pg_try_advisory_lock(78123, 1) as acquired");
      locked = rows[0].acquired;
      if (!locked) return false;
      const next = await c.query(`select report from batches where report ? 'job'
        order by created_at, tag limit 1`);
      if (!next.rows.length) return false;
      await consume(next.rows[0].report);
      return true;
    } finally {
      try {
        if (locked) await c.query("select pg_advisory_unlock(78123, 1)");
        c.release();
      } catch (error) {
        c.release(true);
        throw error;
      }
    }
  }

  async saveBatch(tag: string, report: Record<string, unknown>) {
    await this.pool.query(`insert into batches (tag, report, created_at) values ($1, $2, now())
      on conflict (tag) do update set report = excluded.report`, [tag, JSON.stringify(report)]);
  }

  async listBatches() {
    const { rows } = await this.pool.query("select report from batches order by created_at desc");
    return rows.map((r) => r.report);
  }

  async close() { await this.pool.end(); }
}

// ------------------------------------------------------------------ 内存（测试）
export class MemoryDb implements Db {
  private readonly sessions = new Map<string, Session>();
  private consuming = false;
  async consumeNextBatch(consume: BatchConsumer) {
    if (this.consuming) return false;
    this.consuming = true;
    try {
      const next = Array.from(this.batches.values()).find(b => b.report.job)?.report;
      if (!next) return false;
      await consume(clone(next));
      return true;
    } finally {
      this.consuming = false;
    }
  }
  private readonly batches = new Map<string, { report: Record<string, unknown>; at: number }>();
  private n = 0;

  async saveSession(head: SessionHead, summary: Record<string, unknown>, state: Record<string, unknown>, messages: Message[]) {
    const old = this.sessions.get(head.id);
    const kept = old?.messages ?? [];
    this.sessions.set(head.id, { head: clone(head), summary: clone(summary), state: clone(state),
      messages: [...kept, ...clone(messages.slice(kept.length))] });
  }

  async getSession(id: string) { const s = this.sessions.get(id); return s ? clone(s) : null; }

  async listSessions(q: SessionQuery) {
    const out = [...this.sessions.values()]
      .filter((s) => s.head.kind === q.kind && (!q.taskId || s.head.task_id === q.taskId) && (!q.tag || s.head.tag === q.tag))
      .sort((a, b) => b.head.created_at.localeCompare(a.head.created_at))
      .map((s) => clone({ ...s.head, summary: s.summary }));
    return q.limit ? out.slice(0, q.limit) : out;
  }

  async deleteSession(id: string) {
    this.sessions.delete(id);
  }

  async saveBatch(tag: string, report: Record<string, unknown>) { this.batches.set(tag, { report: clone(report), at: ++this.n }); }
  async listBatches() { return [...this.batches.values()].sort((a, b) => b.at - a.at).map((b) => clone(b.report)); }

  async close() { /* 无 */ }
}
