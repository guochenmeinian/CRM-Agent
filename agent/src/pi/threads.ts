/** Saved web conversations of the pi agent: messages and dataset references only. */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import pg from "pg";
import type { Catalog } from "../agent/tools/datasets.js";

export interface Thread {
  messages: AgentMessage[];
  checkpoint?: import("./context.js").Checkpoint;
  datasets: Catalog;
  nextId: number;
  /** Legacy state, never written by new turns. */
  results?: Record<string, unknown>;
}

export interface ThreadStore {
  load(id: string): Promise<Thread | null>;
  save(id: string, thread: Thread): Promise<void>;
  deleteThread(id: string): Promise<void>;
  close(): Promise<void>;
}

export class MemoryThreads implements ThreadStore {
  private readonly threads = new Map<string, string>();
  async load(id: string) {
    const saved = this.threads.get(id);
    return saved ? (JSON.parse(saved) as Thread) : null;
  }
  async save(id: string, thread: Thread) { this.threads.set(id, JSON.stringify(thread)); }
  async deleteThread(id: string) { this.threads.delete(id); }
  async close() {}
}

export class PgThreads implements ThreadStore {
  private readonly pool: pg.Pool;
  constructor(url: string) { this.pool = new pg.Pool({ connectionString: url, max: 4 }); }

  async init(): Promise<this> {
    await this.pool.query("create table if not exists pi_threads (id text primary key, state jsonb not null, updated_at timestamptz not null default now())");
    return this;
  }
  async load(id: string) {
    const { rows } = await this.pool.query("select state from pi_threads where id = $1", [id]);
    return (rows[0]?.state as Thread) ?? null;
  }
  async save(id: string, thread: Thread) {
    await this.pool.query(
      "insert into pi_threads (id, state) values ($1, $2) on conflict (id) do update set state = excluded.state, updated_at = now()",
      [id, JSON.stringify(thread)]);
  }
  async deleteThread(id: string) { await this.pool.query("delete from pi_threads where id = $1", [id]); }
  async close() { await this.pool.end(); }
}
