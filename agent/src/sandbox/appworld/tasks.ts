/**
 * AppWorld 题库：只读 data/datasets 和每道题的 specs.json，不执行任何东西。
 *
 *   data/datasets/<split>.txt     每行一个题号：train 90、dev 57、test_normal 168、test_challenge 417
 *   data/tasks/<id>/specs.json    题面、supervisor、datetime
 *   data/tasks/<id>/ground_truth  只有 train 和 dev 带：标准解法、难度、涉及的应用
 *
 * 题号是 <场景>_<变体>，比如 82e2fac_1：一个场景 3 个变体，SGC 按场景统计。
 */
import type { SeedPatch } from "./db.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SPLITS = ["train", "dev", "test_normal", "test_challenge"] as const;
export type Split = (typeof SPLITS)[number];
export const isSplit = (s: string): s is Split => (SPLITS as readonly string[]).includes(s);

export interface AppWorldTask {
  task_id: string;
  split: Split;
  instruction: string;
  supervisor: { first_name: string; last_name: string; email: string; phone_number: string };
  datetime: string;
  /** 下面三个只有带标准解法的题有 */
  difficulty?: number;
  apps?: string[];
  num_api_calls?: number;
}

export const scenarioOf = (taskId: string) => taskId.replace(/_\d+$/, "");

const readJson = <T>(p: string): T | null => (existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) as T : null);

export interface Person {
  first_name: string; last_name: string; email: string; phone_number: string;
  /** 以这个人为主角的题数 */
  tasks: number;
  /** 自由提问用的世界（题号） */
  home: string;
}

export interface Profile extends Person {
  sex: string; birthday: string;
  addresses: Array<{ name: string; line: string }>;
  cards: Array<{ name: string; last4: string; expiry: string }>;
  /** 存了密码的应用 */
  accounts: string[];
}

export interface SeedTable {
  table: string;
  inserted: number; updated: number; deleted: number;
  rows: Array<Record<string, unknown>>;
  edits: Array<{ op: "update" | "delete"; id: unknown; set?: Record<string, unknown> }>;
}

export class AppWorldTasks {
  private cache: Map<string, AppWorldTask> | null = null;
  private peopleCache: Person[] | null = null;

  constructor(readonly dataDir: string) {}

  get available(): boolean { return existsSync(join(this.dataDir, "datasets")); }

  ids(split: Split): string[] {
    const p = join(this.dataDir, "datasets", `${split}.txt`);
    return existsSync(p) ? readFileSync(p, "utf-8").split(/\s+/).filter(Boolean) : [];
  }

  load(): Map<string, AppWorldTask> {
    if (this.cache) return this.cache;
    const out = new Map<string, AppWorldTask>();
    for (const split of SPLITS) {
      for (const id of this.ids(split)) {
        const dir = join(this.dataDir, "tasks", id);
        const spec = readJson<{ instruction: string; supervisor: AppWorldTask["supervisor"]; datetime: string }>(join(dir, "specs.json"));
        if (!spec) continue;
        const meta = readJson<{ difficulty?: number; num_api_calls?: number }>(join(dir, "ground_truth", "metadata.json"));
        const apps = readJson<string[]>(join(dir, "ground_truth", "required_apps.json"));
        out.set(id, {
          task_id: id, split, instruction: spec.instruction, supervisor: spec.supervisor, datetime: spec.datetime,
          ...(meta?.difficulty != null ? { difficulty: meta.difficulty } : {}),
          ...(apps ? { apps } : {}),
          ...(meta?.num_api_calls != null ? { num_api_calls: meta.num_api_calls } : {}),
        });
      }
    }
    this.cache = out;
    return out;
  }

  get(id: string): AppWorldTask | undefined { return this.load().get(id); }

  list(split?: Split): AppWorldTask[] {
    return [...this.load().values()].filter((t) => !split || t.split === split);
  }

  /** 标准答案（ground_truth/answer.json）：问答题是一个值，操作题是 null；没有 ground_truth 时 undefined */
  answer(id: string): unknown {
    const p = join(this.dataDir, "tasks", id, "ground_truth", "answer.json");
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : undefined;
  }

  /**
   * 一个人的完整资料：来自他默认世界那道题的 supervisor 补丁（资料、地址、付款卡、各应用的账号）。
   * 卡号只留后四位，CVV 和密码不返回。
   */
  profile(email: string): Profile | null {
    const p = this.people().find((x) => x.email === email);
    if (!p) return null;
    const file = join(this.dataDir, "tasks", p.home, "dbs", "supervisor.jsonl");
    const out: Profile = { ...p, sex: "", birthday: "", addresses: [], cards: [], accounts: [] };
    if (!existsSync(file)) return out;
    for (const line of readFileSync(file, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      const [sql, params = []] = JSON.parse(line) as [string, unknown[]];
      const m = /^INSERT INTO (\w+) \(([^)]*)\)/.exec(sql);
      if (!m) continue;
      const row = Object.fromEntries(m[2].split(",").map((c, i) => [c.trim(), params[i]]));
      if (m[1] === "supervisors") { out.sex = String(row.sex ?? ""); out.birthday = String(row.birthday ?? ""); }
      else if (m[1] === "addresses") out.addresses.push({ name: String(row.name), line: [row.street_address, row.city, row.state, row.zip_code, row.country].filter(Boolean).join(", ") });
      else if (m[1] === "payment_cards") out.cards.push({ name: String(row.card_name), last4: String(row.card_number).slice(-4), expiry: `${row.expiry_year}-${String(row.expiry_month).padStart(2, "0")}` });
      else if (m[1] === "account_passwords") out.accounts.push(String(row.account_name));
    }
    return out;
  }

  /** 这道题的场景补丁有几行（不算 supervisor 和 api_docs）：0 = 只指定了用户 */
  seedSize(id: string): number {
    const dir = join(this.dataDir, "tasks", id, "dbs");
    if (!existsSync(dir)) return 0;
    let n = 0;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".jsonl") || file === "api_docs.jsonl" || file === "supervisor.jsonl") continue;
      n += readFileSync(join(dir, file), "utf-8").split("\n").filter((l) => l.trim() && !l.includes("_fts")).length;
    }
    return n;
  }

  /**
   * 题库里出现过的人（每道题的 supervisor），按题数从多到少。home 是这个人"最干净"的世界：
   * 他的题里场景补丁最少的那道（最好是只指定了用户、什么都没放的），自由提问就在这个世界里问。
   */
  people(): Person[] {
    if (this.peopleCache) return this.peopleCache;
    const by = new Map<string, { p: Person; size: number }>();
    for (const t of this.load().values()) {
      const s = t.supervisor;
      const size = this.seedSize(t.task_id);
      const cur = by.get(s.email);
      if (!cur) { by.set(s.email, { p: { ...s, tasks: 1, home: t.task_id }, size }); continue; }
      cur.p.tasks++;
      if (size < cur.size || (size === cur.size && t.task_id < cur.p.home)) { cur.p.home = t.task_id; cur.size = size; }
    }
    this.peopleCache = [...by.values()].map((x) => x.p)
      .sort((a, b) => b.tasks - a.tasks || a.first_name.localeCompare(b.first_name));
    return this.peopleCache;
  }

  /**
   * 这道题在共用的底库上放了什么（tasks/<id>/dbs/*.jsonl，SQL 补丁）：按 应用.表 分组，INSERT 还原成行，
   * UPDATE / DELETE 只记哪行改了哪些列。supervisor 是"你是谁"，api_docs 是接口文档，都不算场景数据。
   */
  /** 题目在某张表上的全部补丁（数据页把它叠在底库上） */
  seedFor(id: string, table: string): SeedPatch {
    const t = this.seed(id, Number.MAX_SAFE_INTEGER).find((x) => x.table === table);
    return { rows: t?.rows ?? [], edits: t?.edits ?? [] };
  }

  seed(id: string, limit = 40): SeedTable[] {
    const dir = join(this.dataDir, "tasks", id, "dbs");
    if (!existsSync(dir)) return [];
    const tables = new Map<string, SeedTable>();
    for (const file of readdirSync(dir).sort()) {
      const app = file.replace(/\.jsonl$/, "");
      if (!file.endsWith(".jsonl") || app === "api_docs" || app === "supervisor") continue;   // _fts 是全文索引的影子表，不算
      for (const line of readFileSync(join(dir, file), "utf-8").split("\n")) {
        if (!line.trim()) continue;
        const [sql, params = []] = JSON.parse(line) as [string, unknown[]];
        const m = /^(INSERT INTO|UPDATE|DELETE FROM) (\w+)/.exec(sql);
        if (!m || m[2].includes("_fts")) continue;
        const key = `${app}.${m[2]}`;
        const t = tables.get(key) ?? { table: key, inserted: 0, updated: 0, deleted: 0, rows: [], edits: [] };
        tables.set(key, t);
        if (m[1] === "INSERT INTO") {
          t.inserted++;
          const cols = /\(([^)]*)\) VALUES/.exec(sql)?.[1].split(",").map((c) => c.trim()) ?? [];
          if (t.rows.length < limit) t.rows.push(Object.fromEntries(cols.map((c, i) => [c, params[i]]).filter(([c]) => c !== "record_hash")));
        } else {
          const id = params[params.length - 1];
          if (m[1] === "UPDATE") {
            t.updated++;
            const cols = (/SET (.*) WHERE/.exec(sql)?.[1] ?? "").split(",").map((c) => c.trim().replace(/=\?$/, ""));
            if (t.edits.length < limit) t.edits.push({ op: "update", id, set: Object.fromEntries(cols.map((c, i) => [c, params[i]]).filter(([c]) => c !== "record_hash")) });
          } else {
            t.deleted++;
            if (t.edits.length < limit) t.edits.push({ op: "delete", id });
          }
        }
      }
    }
    return [...tables.values()];
  }

  /**
   * 哪些测试的断言是“应为 == 实际”的顺序：读 evaluation.py，每个 with test("""要求""") 块里第一个 test.case(第一个参数, …)，
   * 第一个参数是标准数据（ground_truth、private_data、public_data）或字面量时算。返回这些测试的要求（空白压成一个空格）。
   * 断言信息只打印两边的值，不说哪边是 agent 的，前端靠这个判断。
   */
  expectedFirst(id: string): string[] {
    const p = join(this.dataDir, "tasks", id, "ground_truth", "evaluation.py");
    if (!existsSync(p)) return [];
    const out: string[] = [];
    for (const block of readFileSync(p, "utf-8").split(/with test\(\s*/).slice(1)) {
      const name = block.match(/^"""([\s\S]*?)"""/)?.[1];
      const first = block.match(/test\.case\(\s*([^,]+?)\s*,/)?.[1];
      if (name && first && (/ground_truth|private_data|public_data|expected/.test(first) || /^[\d\[{("'-]/.test(first))) {
        out.push(name.replace(/\s+/g, " ").trim());
      }
    }
    return out;
  }

  /** 标准解法（只有 train、dev 有）：编译版是一个 solution(apis, requester) 函数 */
  solution(id: string): string | null {
    const p = join(this.dataDir, "tasks", id, "ground_truth", "compiled_solution.py");
    return existsSync(p) ? readFileSync(p, "utf-8") : null;
  }
}

/** 按题号哈希稳定地抽 n 道：同样的 n 每次是同一批，而且同一个场景的变体一起进或一起出 */
export function sampleTasks<T extends { task_id: string }>(tasks: T[], n: number): T[] {
  if (!n || n >= tasks.length) return tasks;
  const h = (s: string) => [...s].reduce((a, c) => (Math.imul(a, 31) + c.charCodeAt(0)) >>> 0, 7);
  const scenarios = [...new Set(tasks.map((t) => scenarioOf(t.task_id)))].sort((a, b) => h(a) - h(b) || a.localeCompare(b));
  const picked = new Set<string>();
  const out: T[] = [];
  for (const s of scenarios) {
    if (out.length >= n) break;
    picked.add(s);
    out.push(...tasks.filter((t) => scenarioOf(t.task_id) === s));
  }
  return out.slice(0, n);
}
