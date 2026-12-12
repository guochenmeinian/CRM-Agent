"use client";

import { useEffect, useState } from "react";
import { getSeed, type Row, type SeedTable, type TableChange } from "@/lib/api";
import Icon from "./Icon";
import s from "./Tables.module.css";

/* 数据和改动：这道题放进世界的场景数据，和这一轮跑完后改了哪些行。无边框，表格只用行间细线。 */

const cell = (v: unknown) => {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v.replace(/\.000000$/, "");
  return JSON.stringify(v);
};
const short = (v: unknown) => { const t = cell(v); return t.length > 60 ? `${t.slice(0, 60)}…` : t; };

function Grid({ rows, tone }: { rows: Row[]; tone?: "add" | "del" }) {
  // 时间列放最后，先看内容
  const late = (c: string) => /_at$|^created|^updated/.test(c) ? 1 : 0;
  const cols = [...new Set(rows.flatMap(r => Object.keys(r)))].sort((a, b) => late(a) - late(b));
  if (!rows.length) return null;
  return (
    <div className={s.scroll}>
      <table className={`${s.grid} ${tone === "add" ? s.add : tone === "del" ? s.del : ""}`}>
        <thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(c => <td key={c} title={cell(r[c])}>{short(r[c])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Section({ name, counts, children, open: initial }: { name: string; counts: string[]; children: React.ReactNode; open: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className={s.section}>
      <button className={s.head} onClick={() => setOpen(v => !v)}>
        <Icon name="arrow" size={11} className={open ? s.chevOpen : s.chev} />
        <code>{name}</code>
        <span className={s.counts}>{counts.join(" · ")}</span>
      </button>
      {open && <div className={s.body}>{children}</div>}
    </section>
  );
}

const more = (shown: number, total: number) => total > shown ? <p className={s.more}>还有 {total - shown} 行</p> : null;

export function SeedView({ taskId }: { taskId: string }) {
  const [tables, setTables] = useState<SeedTable[] | null>(null);
  useEffect(() => { setTables(null); getSeed(taskId).then(setTables).catch(() => setTables([])); }, [taskId]);
  if (!tables) return <p className={s.quiet}>加载中</p>;
  if (!tables.length) return <p className={s.quiet}>这道题只指定了用户，没有另放数据</p>;
  return (
    <div className={s.wrap}>
      {tables.map((t, i) => (
        <Section key={t.table} name={t.table} open={i < 2}
          counts={[t.inserted && `新增 ${t.inserted}`, t.updated && `修改 ${t.updated}`, t.deleted && `删除 ${t.deleted}`].filter(Boolean) as string[]}>
          <Grid rows={t.rows} />
          {more(t.rows.length, t.inserted)}
          {t.edits.length > 0 && (
            <ul className={s.edits}>
              {t.edits.map((e, j) => (
                <li key={j}>
                  <span className={e.op === "delete" ? s.tagDel : s.tagUpd}>{e.op === "delete" ? "删除" : "修改"}</span>
                  <code>id {cell(e.id)}</code>
                  {e.set && Object.entries(e.set).map(([k, v]) => <span key={k} className={s.kv}>{k} = <b>{short(v)}</b></span>)}
                </li>
              ))}
            </ul>
          )}
          {more(t.edits.length, t.updated + t.deleted)}
        </Section>
      ))}
    </div>
  );
}

export function ChangesView({ changes }: { changes: TableChange[] | undefined }) {
  if (changes === undefined) return <p className={s.quiet}>这次运行没有记录改动</p>;
  if (!changes.length) return <p className={s.quiet}>没有改任何数据</p>;
  return (
    <div className={s.wrap}>
      {changes.map((c, i) => (
        <Section key={c.model} name={c.model} open={i < 4}
          counts={[c.counts.added && `新增 ${c.counts.added}`, c.counts.updated && `修改 ${c.counts.updated}`, c.counts.removed && `删除 ${c.counts.removed}`].filter(Boolean) as string[]}>
          <Grid rows={c.added} tone="add" />
          {more(c.added.length, c.counts.added)}
          {c.updated.length > 0 && (
            <ul className={s.edits}>
              {c.updated.map(u => (
                <li key={u.id}>
                  <code>id {u.id}</code>
                  {u.fields.map(f => (
                    <span key={f} className={s.kv}>{f} <del>{short(u.before[f])}</del> → <b>{short(u.after[f])}</b></span>
                  ))}
                </li>
              ))}
            </ul>
          )}
          {more(c.updated.length, c.counts.updated)}
          <Grid rows={c.removed} tone="del" />
          {more(c.removed.length, c.counts.removed)}
        </Section>
      ))}
    </div>
  );
}
