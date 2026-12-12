"use client";

import { useEffect, useMemo, useState } from "react";
import { getDb, getDbTable, getSeed, type DbApp, type DbPage, type Row, type SeedTable, type TableChange } from "@/lib/api";
import { num } from "@/lib/tools";
import Icon from "../ui/Icon";
import s from "./Db.module.css";

/* 数据：这个世界的全部数据库。
 *   列表  每个应用一组，下面是表和行数；题目放过数据的表、这段对话改过的表带标记，改过的表另外排在最上面
 *   一张表  先是这段对话的改动，像 git diff：绿的是新增，红的是删除，改过的行一减一加；下面是表的内容，
 *           题目放进来的行标蓝，这段对话改过、删掉的行就地标出来 */

const PAGE = 50;
const cell = (v: unknown) => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "string") return v.replace(/\.000000$/, "");
  return typeof v === "object" ? JSON.stringify(v) : String(v);
};
const short = (v: unknown, n = 48) => { const t = cell(v); return t.length > n ? `${t.slice(0, n)}…` : t; };

let appsCache: DbApp[] | null = null;

/** 改动里的模型名（venmo.GlobalTextMessage）对到库里的表（venmo.global_text_messages） */
function tableOf(model: string, tables: Set<string>): string {
  const [app, cls = ""] = model.split(".");
  const snake = cls.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const cands = [`${snake}s`, `${snake}es`, snake.replace(/y$/, "ies"), snake];
  return `${app}.${cands.find(c => tables.has(`${app}.${c}`)) ?? `${snake}s`}`;
}

type Counts = { added: number; updated: number; removed: number };
function Badge({ c, seed }: { c?: Counts; seed?: boolean }) {
  return (
    <span className={s.badges}>
      {seed && <i className={s.seedDot} title="题目放过数据" />}
      {!!c?.added && <em className={s.add}>+{c.added}</em>}
      {!!c?.updated && <em className={s.mod}>~{c.updated}</em>}
      {!!c?.removed && <em className={s.del}>−{c.removed}</em>}
    </span>
  );
}

export default function Db({ taskId, changes }: { taskId: string; changes?: TableChange[] }) {
  const [apps, setApps] = useState<DbApp[] | null>(appsCache);
  const [seed, setSeed] = useState<SeedTable[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [fold, setFold] = useState<Record<string, boolean>>({});

  useEffect(() => { if (!appsCache) getDb().then(a => { appsCache = a; setApps(a); }).catch(() => setApps([])); }, []);
  useEffect(() => { setSeed([]); getSeed(taskId).then(setSeed).catch(() => setSeed([])); }, [taskId]);

  const all = useMemo(() => new Set((apps ?? []).flatMap(a => a.tables.map(t => t.table))), [apps]);
  const byTable = useMemo(() => new Map((changes ?? []).map(c => [tableOf(c.model, all), c])), [changes, all]);
  const seeded = useMemo(() => new Set(seed.map(t => t.table)), [seed]);

  if (open) return <TableView table={open} taskId={taskId} change={byTable.get(open)} seeded={seeded.has(open)} onBack={() => setOpen(null)} />;
  if (!apps) return <p className={s.quiet}>加载中</p>;

  const needle = q.trim().toLowerCase();
  const rowOf = (table: string, rows: number) => (
    <button key={table} className={s.tableRow} onClick={() => setOpen(table)}>
      <Icon name="table" size={13} className={s.tableIcon} />
      <span className={s.tableName}>{needle ? table : table.split(".")[1]}</span>
      <Badge c={byTable.get(table)?.counts} seed={seeded.has(table)} />
      <small>{num(rows)}</small>
    </button>
  );
  const sizes = new Map(apps.flatMap(a => a.tables.map(t => [t.table, t.rows] as const)));

  return (
    <div className={s.wrap}>
      <label className={s.search}>
        <Icon name="search" size={14} />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="找表" />
      </label>
      {!needle && byTable.size > 0 && (
        <section className={s.group}>
          <div className={s.groupHead}><b>改动</b><small>{byTable.size} 张表</small></div>
          {[...byTable.keys()].map(t => <div key={t} className={s.changed}>{rowOf(t, sizes.get(t) ?? 0)}<small className={s.app}>{t.split(".")[0]}</small></div>)}
        </section>
      )}
      {needle ? (
        <section className={s.group}>
          {[...all].filter(t => t.includes(needle)).map(t => rowOf(t, sizes.get(t) ?? 0))}
        </section>
      ) : apps.map(a => {
        const touched = a.tables.some(t => byTable.has(t.table) || seeded.has(t.table));
        const isOpen = fold[a.app] ?? touched;
        return (
          <section key={a.app} className={s.group}>
            <button className={s.appHead} onClick={() => setFold(f => ({ ...f, [a.app]: !isOpen }))}>
              <Icon name="arrow" size={11} className={isOpen ? s.chevOpen : s.chev} />
              <b>{a.app}</b>
              {touched && <i className={s.appDot} />}
              <small>{a.tables.length} 张表 · {num(a.tables.reduce((n, t) => n + t.rows, 0))} 行</small>
            </button>
            {isOpen && <div className={s.tables}>{a.tables.map(t => rowOf(t.table, t.rows))}</div>}
          </section>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- 一张表 */

function Diff({ c, onJump }: { c: TableChange; onJump: (id: number) => void }) {
  const more = c.counts.added - c.added.length + c.counts.updated - c.updated.length + c.counts.removed - c.removed.length;
  const kv = (r: Row) => Object.entries(r).map(([k, v]) => <span key={k} className={s.kv}><b>{k}</b>={short(v, 80)}</span>);
  return (
    <div className={s.diff}>
      {c.updated.map(u => (
        <div key={`u${u.id}`} className={s.hunk}>
          <button className={s.hunkHead} onClick={() => onJump(u.id)}>@@ id {u.id}</button>
          <div className={`${s.line} ${s.lineDel}`}><i>-</i><span>{u.fields.map(f => <span key={f} className={s.kv}><b>{f}</b>=<mark>{short(u.before[f], 80)}</mark></span>)}</span></div>
          <div className={`${s.line} ${s.lineAdd}`}><i>+</i><span>{u.fields.map(f => <span key={f} className={s.kv}><b>{f}</b>=<mark>{short(u.after[f], 80)}</mark></span>)}</span></div>
        </div>
      ))}
      {c.added.map((r, i) => (
        <div key={`a${i}`} className={s.hunk}>
          <div className={s.hunkHead}>@@ 新增 id {cell(r.id)}</div>
          <div className={`${s.line} ${s.lineAdd}`}><i>+</i><span>{kv(r)}</span></div>
        </div>
      ))}
      {c.removed.map((r, i) => (
        <div key={`r${i}`} className={s.hunk}>
          <button className={s.hunkHead} onClick={() => onJump(Number(r.id))}>@@ 删除 id {cell(r.id)}</button>
          <div className={`${s.line} ${s.lineDel}`}><i>-</i><span>{kv(r)}</span></div>
        </div>
      ))}
      {more > 0 && <div className={s.more}>还有 {more} 行</div>}
    </div>
  );
}

function TableView({ table, taskId, change, seeded, onBack }: {
  table: string; taskId: string; change?: TableChange; seeded: boolean; onBack: () => void;
}) {
  const [page, setPage] = useState<DbPage | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [err, setErr] = useState("");
  const [jump, setJump] = useState<{ id: number; n: number } | null>(null);   // 从改动点过来：翻到这一行并闪一下
  const goTo = (o: number) => { setJump(null); setOffset(o); };

  // 第一次打开：有改过的行就翻到第一行改动所在的那页；只有新增的行（题目放的、这段对话加的）就翻到表尾
  useEffect(() => {
    setErr("");
    const firstEdit = [...(change?.updated ?? []).map(u => u.id), ...(change?.removed ?? []).map(r => Number(r.id))].filter(Number.isFinite).sort((a, b) => a - b)[0];
    const tail = seeded || !!change?.counts.added;
    const around = jump ? jump.id : offset === null && firstEdit !== undefined && !query ? firstEdit : undefined;
    getDbTable({ table, task: taskId, offset: offset ?? 0, limit: PAGE, q: query, around }).then(p => {
      if (offset === null && around === undefined && tail && p.total > PAGE) { setOffset(Math.floor((p.total - 1) / PAGE) * PAGE); return; }
      setPage(p);
    }).catch(e => setErr(String(e instanceof Error ? e.message : e)));
  }, [table, taskId, offset, query, seeded, change, jump]);
  useEffect(() => {
    if (jump && page) document.querySelector(`[data-row="${jump.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [jump, page]);

  const upd = new Map((change?.updated ?? []).map(u => [String(u.id), u]));
  const gone = new Set((change?.removed ?? []).map(r => String(r.id)));
  // id 在最前，时间类的列放最后，先看内容
  const rank = (c: string) => c === "id" ? 0 : /(_at|_on|_in|_expiry|_date|_time)$|^(created|updated|last_)/.test(c) ? 2 : 1;
  const cols = page ? [...page.columns].sort((a, b) => rank(a) - rank(b)) : [];
  const at = page?.offset ?? 0;
  // 这段对话新增的行不在底库里：翻到表尾时接在后面，标绿
  const extra = page && !query && at + PAGE >= page.total ? change?.added ?? [] : [];

  return (
    <div className={s.wrap}>
      <div className={s.detailHead}>
        <button className={s.back} onClick={onBack} aria-label="返回"><Icon name="arrow" size={13} /></button>
        <code>{table}</code>
        <Badge c={change?.counts} seed={seeded} />
        <span className={s.grow} />
        {page && <small>{num(page.total + (change?.counts.added ?? 0) - (change?.counts.removed ?? 0))} 行</small>}
      </div>

      {change && <Diff c={change} onJump={id => { setQuery(""); setQ(""); setJump({ id, n: Date.now() }); }} />}

      <div className={s.toolbar}>
        <label className={s.search}>
          <Icon name="search" size={14} />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="在这张表里找"
            onKeyDown={e => { if (e.key === "Enter") { goTo(0); setQuery(q.trim()); } }} />
        </label>
        {page && page.total > PAGE && (
          <span className={s.pager}>
            <button disabled={at === 0} onClick={() => goTo(0)} aria-label="第一页">«</button>
            <button disabled={at === 0} onClick={() => goTo(Math.max(0, at - PAGE))} aria-label="上一页">‹</button>
            <small>{num(at + 1)}–{num(Math.min(at + PAGE, page.total))}</small>
            <button disabled={at + PAGE >= page.total} onClick={() => goTo(at + PAGE)} aria-label="下一页">›</button>
            <button disabled={at + PAGE >= page.total} onClick={() => goTo(Math.floor((page.total - 1) / PAGE) * PAGE)} aria-label="最后一页">»</button>
          </span>
        )}
      </div>

      {err ? <p className={s.quiet}>{err}</p> : !page ? <p className={s.quiet}>加载中</p> : !page.rows.length && !extra.length ? <p className={s.quiet}>没有行</p> : (
        <div className={s.scroll}>
          <table className={s.grid}>
            <thead><tr><th />{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>
              {page.rows.map((r, i) => {
                const id = String(r.id);
                const mark = page.marks[id];
                const u = upd.get(id);
                const cls = gone.has(id) || mark?.op === "removed" ? s.rowDel : u ? s.rowMod : mark?.op === "added" ? s.rowSeed : mark ? s.rowSeedMod : "";
                return (
                  <tr key={jump && String(jump.id) === id ? `j${jump.n}` : i} data-row={id} className={`${cls} ${jump && String(jump.id) === id ? s.flash : ""}`}>
                    <td className={s.gutter}>{gone.has(id) ? "−" : u ? "~" : mark?.op === "added" ? "+" : ""}</td>
                    {cols.map(c => (
                      <td key={c} title={cell(r[c])} className={u?.fields.includes(c) || mark?.fields?.includes(c) ? s.cellMod : ""}>
                        {u?.fields.includes(c) ? <><del>{short(u.before[c], 24)}</del> {short(u.after[c], 24)}</> : short(r[c])}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {extra.map((r, i) => (
                <tr key={`x${i}`} className={s.rowAdd}>
                  <td className={s.gutter}>+</td>
                  {cols.map(c => <td key={c} title={cell(r[c])}>{short(r[c])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
