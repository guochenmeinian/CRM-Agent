/**
 * Read-only SQLite snapshot viewer client (b2b.sqlite / b2c.sqlite) for browsing the official 27 CRM objects in the UI.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { AGENT_ROOT } from "../../config.js";
import type { OrgType } from "./tasks.js";

const WORKER_PY = join(AGENT_ROOT, "scripts", "crm_worker.py");

export interface DbApp {
  app: string;
  tables: Array<{ table: string; rows: number }>;
}

export interface DbPage {
  table: string;
  columns: string[];
  total: number;
  offset: number;
  rows: Array<Record<string, unknown>>;
}

interface PendingReq {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CrmSqlite {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private seq = 0;
  private readonly pending = new Map<number, PendingReq>();

  constructor(readonly crmDir: string) {
    mkdirSync(crmDir, { recursive: true });
  }

  dbPath(org: OrgType = "b2b"): string {
    return join(this.crmDir, `${org}.sqlite`);
  }

  hasSnapshot(org: OrgType = "b2b"): boolean {
    return existsSync(this.dbPath(org));
  }

  private ensureWorker(): ChildProcessWithoutNullStreams {
    if (this.proc && !this.proc.killed) return this.proc;
    const child = spawn("python3", ["-u", WORKER_PY], { stdio: ["pipe", "pipe", "pipe"] });
    child.unref();
    const rl = createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as { id: number; ok: boolean; data?: unknown; error?: string };
        const req = this.pending.get(msg.id);
        if (!req) return;
        clearTimeout(req.timer);
        this.pending.delete(msg.id);
        if (msg.ok) req.resolve(msg.data);
        else req.reject(new Error(msg.error || "SQLite worker error"));
      } catch {
        // ignore malformed line
      }
    });
    const failAll = (why: string) => {
      for (const [id, req] of this.pending) {
        clearTimeout(req.timer);
        req.reject(new Error(why));
        this.pending.delete(id);
      }
      if (this.proc === child) this.proc = null;
    };
    child.on("exit", (code) => failAll(`crm_worker exited (${code ?? "signal"})`));
    child.on("error", (err) => failAll(err.message));
    this.proc = child;
    return child;
  }

  async rpc<T = any>(op: string, org: OrgType, payload: Record<string, unknown> = {}, timeoutMs = 8000): Promise<T> {
    const id = ++this.seq;
    const worker = this.ensureWorker();
    const msg = JSON.stringify({ id, op, base_db: this.dbPath(org), ...payload });
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`SQLite ${op} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      worker.stdin.write(msg + "\n");
    });
  }

  async status(org: OrgType = "b2b"): Promise<{ org_type: OrgType; ok: boolean; tables: number; rows: number }> {
    if (!this.hasSnapshot(org)) return { org_type: org, ok: false, tables: 0, rows: 0 };
    const res = await this.rpc<{ ok: boolean; tables: number; rows: number }>("ping", org).catch(() => ({
      ok: false,
      tables: 0,
      rows: 0,
    }));
    return { org_type: org, ...res };
  }

  apps(org: OrgType = "b2b"): Promise<DbApp[]> {
    if (!this.hasSnapshot(org)) return Promise.resolve([]);
    return this.rpc<DbApp[]>("apps", org);
  }

  page(org: OrgType, table: string, offset = 0, limit = 50, q = ""): Promise<DbPage> {
    return this.rpc<DbPage>("page", org, { table, offset, limit, q });
  }

  close(): void {
    if (this.proc && !this.proc.killed) this.proc.kill();
    this.proc = null;
  }
}
