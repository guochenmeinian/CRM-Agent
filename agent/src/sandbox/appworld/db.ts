/**
 * 直接读 AppWorld 的底库（data/base_dbs/<应用>.db，SQLite）：列出每个应用的表和行数、按页取一张表的行。只读。
 * 所有题共用这一份底库，题目自己的场景数据（tasks/<id>/dbs）和跑出来的改动由调用方叠在上面。
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface DbTable { table: string; rows: number }
export interface DbApp { app: string; tables: DbTable[] }
type Row = Record<string, unknown>;
/** 一行在这个世界里的来历：题目放进来的（added）、题目改过的（updated，改了哪些列）、题目删掉的（removed） */
export type SeedMark = { op: "added" | "updated" | "removed"; fields?: string[] };
export interface DbPage { table: string; columns: string[]; total: number; offset: number; rows: Row[]; marks: Record<string, SeedMark> }
/** 题目的场景补丁里这张表的部分（全部行，不截断） */
export interface SeedPatch { rows: Row[]; edits: Array<{ op: "update" | "delete"; id: unknown; set?: Row }> }

/** 不给人看的：内部的管理库、API 文档、全文索引的影子表、自增计数 */
const SKIP_APPS = new Set(["admin", "api_docs", "supervisor"]);
const SKIP_TABLE = /_fts|^sqlite_/;
const SKIP_COLS = new Set(["record_hash"]);
const NAME = /^[a-z_][a-z0-9_]*$/;

export class AppWorldDb {
  private dbs = new Map<string, DatabaseSync>();
  private appsCache: DbApp[] | null = null;
  constructor(private readonly dataDir: string) {}

  private dir() { return join(this.dataDir, "base_dbs"); }

  private open(app: string): DatabaseSync {
    let db = this.dbs.get(app);
    if (!db) {
      const p = join(this.dir(), `${app}.db`);
      if (!NAME.test(app) || SKIP_APPS.has(app) || !existsSync(p)) throw new Error(`没有这个应用：${app}`);
      db = new DatabaseSync(p, { readOnly: true });
      this.dbs.set(app, db);
    }
    return db;
  }

  /** 每个应用的表和行数（第一次要数一遍，之后缓存；底库不会变） */
  apps(): DbApp[] {
    if (this.appsCache) return this.appsCache;
    if (!existsSync(this.dir())) return [];
    const out: DbApp[] = [];
    for (const f of readdirSync(this.dir()).sort()) {
      const app = f.replace(/\.db$/, "");
      if (!f.endsWith(".db") || SKIP_APPS.has(app)) continue;
      const db = this.open(app);
      const names = (db.prepare("select name from sqlite_master where type = 'table' order by name").all() as { name: string }[])
        .map((r) => r.name).filter((n) => !SKIP_TABLE.test(n));
      out.push({ app, tables: names.map((n) => ({ table: `${app}.${n}`, rows: Number((db.prepare(`select count(*) as n from "${n}"`).get() as { n: number }).n) })) });
    }
    this.appsCache = out;
    return out;
  }

  /**
   * 一张表的一页，按 id 排；q 是在所有列里模糊找。seed 是题目在这张表上的补丁：
   * 新插的行没写 id，按自增接在底库最大 id 后面，排在底库的行之后；改过和删掉的行原地标出来。
   */
  page(table: string, offset = 0, limit = 50, q = "", seed?: SeedPatch, around?: number): DbPage {
    const [app, name] = table.split(".");
    if (!app || !name || !NAME.test(name) || SKIP_TABLE.test(name)) throw new Error(`没有这张表：${table}`);
    const db = this.open(app);
    const info = db.prepare(`pragma table_info("${name}")`).all() as { name: string }[];
    if (!info.length) throw new Error(`没有这张表：${table}`);
    const all = info.map((c) => c.name);
    const columns = all.filter((c) => !SKIP_COLS.has(c));
    const where = q ? `where ${all.map((c) => `cast("${c}" as text) like ?`).join(" or ")}` : "";
    const args = q ? all.map(() => `%${q}%`) : [];
    const order = all.includes("id") ? "order by id" : "";
    limit = Math.min(Math.max(limit, 1), 200);
    offset = Math.max(offset, 0);
    // around：翻到这个 id 所在的那一页
    if (around !== undefined && all.includes("id") && !q) {
      const before = Number((db.prepare(`select count(*) as n from "${name}" where id < ?`).get(around) as { n: number }).n);
      offset = Math.floor(before / limit) * limit;
    }
    const base = Number((db.prepare(`select count(*) as n from "${name}" ${where}`).get(...args) as { n: number }).n);
    const rows = (db.prepare(`select ${columns.map((c) => `"${c}"`).join(", ")} from "${name}" ${where} ${order} limit ? offset ?`)
      .all(...args, limit, offset) as Row[]).map((r) => ({ ...r }));
    const marks: Record<string, SeedMark> = {};
    // 题目新插的行：补上 id，过滤后接在底库的行后面
    const maxId = all.includes("id") ? Number((db.prepare(`select max(id) as m from "${name}"`).get() as { m: number | null }).m ?? 0) : 0;
    const added: Row[] = (seed?.rows ?? []).map((r, i) => ({ ...(all.includes("id") && r.id == null ? { id: maxId + i + 1 } : {}), ...r }))
      .filter((r) => !q || Object.values(r).some((v) => String(v ?? "").toLowerCase().includes(q.toLowerCase())));
    const start = Math.max(0, offset - base);
    for (const r of added.slice(start, start + limit - rows.length)) { rows.push(Object.fromEntries(columns.map((c) => [c, r[c] ?? null]))); marks[String(r.id)] = { op: "added" }; }
    // 题目改过、删掉的行：改的照改，删的留着标出来
    for (const e of seed?.edits ?? []) {
      const row = rows.find((r) => String(r.id) === String(e.id));
      if (!row) continue;
      if (e.op === "delete") { marks[String(e.id)] = { op: "removed" }; continue; }
      Object.assign(row, e.set);
      if (marks[String(e.id)]?.op !== "added") marks[String(e.id)] = { op: "updated", fields: Object.keys(e.set ?? {}) };
    }
    return { table, columns, total: base + added.length, offset, rows, marks };
  }

  /** 这个人在各个应用里的用户 id（phone 按手机号，其余按邮箱） */
  userIds(email: string, phone: string): Array<{ app: string; id: number }> {
    const out: Array<{ app: string; id: number }> = [];
    for (const { app } of this.apps()) {
      const db = this.open(app);
      const cols = (db.prepare(`pragma table_info("users")`).all() as { name: string }[]).map((c) => c.name);
      const key = cols.includes("email") ? "email" : cols.includes("phone_number") ? "phone_number" : "";
      if (!key) continue;
      const r = db.prepare(`select id from users where ${key} = ?`).get(key === "email" ? email : phone) as { id: number } | undefined;
      if (r) out.push({ app, id: Number(r.id) });
    }
    return out;
  }

  close() { for (const db of this.dbs.values()) db.close(); this.dbs.clear(); }
}
