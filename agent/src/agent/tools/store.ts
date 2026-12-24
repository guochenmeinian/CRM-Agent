import { randomUUID } from "node:crypto";
import pg from "pg";

export type Stored = { key: string; expires: number };
const TTL = 24 * 3600_000;
const MAX_BYTES = 32 * 1024 * 1024;
const expired = () => Error("Result expired or unavailable. Repeat the source query before continuing.");

/** Private to the runtime. Only metadata goes into new graph checkpoints. */
export class ResultStore {
  private pool?: pg.Pool;
  private memory = new Map<string, Stored & { thread: string; data: string }>();
  private bytes = 0;
  constructor(
    url?: string,
    private ttl = TTL,
  ) {
    if (url) this.pool = new pg.Pool({ connectionString: url, max: 4 });
  }
  async init() {
    await this.pool?.query(`CREATE TABLE IF NOT EXISTS crm_results (
      thread text NOT NULL, id uuid NOT NULL, payload jsonb NOT NULL,
      expires_at timestamptz NOT NULL, PRIMARY KEY(thread,id));
      CREATE INDEX IF NOT EXISTS crm_results_expiry ON crm_results(expires_at)`);
    await this.sweep();
    return this;
  }
  async put(thread: string, value: unknown): Promise<Stored> {
    const data = JSON.stringify(value);
    const size = Buffer.byteLength(data);
    if (size > MAX_BYTES) throw Error("Result exceeds 32 MiB. Aggregate in SOQL or select fewer fields.");
    const ref = { key: randomUUID(), expires: Date.now() + this.ttl };
    if (this.pool) {
      await this.pool.query("INSERT INTO crm_results(thread,id,payload,expires_at) VALUES ($1,$2,$3,$4)", [
        thread,
        ref.key,
        data,
        new Date(ref.expires),
      ]);
    } else {
      while (this.bytes + size > 64 * 1024 * 1024) this.remove(this.memory.values().next().value!.key);
      this.memory.set(ref.key, { ...ref, thread, data });
      this.bytes += size;
    }
    return ref;
  }
  async get(thread: string, ref: Stored): Promise<unknown> {
    if (Date.now() >= ref.expires) throw expired();
    if (this.pool) {
      const { rows } = await this.pool.query(
        "SELECT payload FROM crm_results WHERE thread=$1 AND id=$2 AND expires_at>now()",
        [thread, ref.key],
      );
      if (!rows.length) throw expired();
      return rows[0].payload;
    }
    const item = this.memory.get(ref.key);
    if (!item || item.thread !== thread || item.expires <= Date.now()) throw expired();
    return JSON.parse(item.data);
  }
  private remove(key: string) {
    this.bytes -= Buffer.byteLength(this.memory.get(key)!.data);
    this.memory.delete(key);
  }
  async deleteThread(thread: string) {
    if (this.pool) await this.pool.query("DELETE FROM crm_results WHERE thread=$1", [thread]);
    else for (const item of this.memory.values()) if (item.thread === thread) this.remove(item.key);
  }
  async sweep() {
    if (this.pool) await this.pool.query("DELETE FROM crm_results WHERE expires_at<=now()");
    else for (const item of this.memory.values()) if (item.expires <= Date.now()) this.remove(item.key);
  }
  async close() {
    await this.pool?.end();
  }
}
