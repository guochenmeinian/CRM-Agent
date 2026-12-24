"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getDb, getDbTable, type DbApp, type DbPage, type OrgType, type Row } from "@/lib/api";
import { num } from "@/lib/tools";
import Icon from "../ui/Icon";
import s from "./Db.module.css";

const PAGE = 50;
const MODULE_LABEL: Record<string, string> = {
  sales_cpq: "销售与报价",
  service_kb: "服务与知识库",
  customers_org: "客户、联系人与区域",
  comms_activity: "通话、邮件与活动",
  other: "其他",
};

const cell = (v: unknown) => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "string") return v.replace(/\.000000$/, "");
  return typeof v === "object" ? JSON.stringify(v) : String(v);
};
const short = (v: unknown, n = 48) => {
  const t = cell(v);
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const rowId = (r: Row) => String(r.Id ?? r.id ?? "");

export default function Db({ orgType }: { orgType: OrgType }) {
  const [apps, setApps] = useState<DbApp[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [fold, setFold] = useState<Record<string, boolean>>({ sales_cpq: true, service_kb: true });

  useEffect(() => {
    let active = true;
    setOpen(null);
    getDb(orgType)
      .then((data) => {
        if (active) setApps(data);
      })
      .catch(() => {
        if (active) setApps([]);
      });
    return () => {
      active = false;
    };
  }, [orgType]);

  const all = useMemo(() => new Set((apps ?? []).flatMap((a) => a.tables.map((t) => t.table))), [apps]);

  if (open) {
    return <TableView key={`${orgType}:${open}`} table={open} orgType={orgType} onBack={() => setOpen(null)} />;
  }
  if (!apps) return <p className={s.quiet}>正在加载 {orgType.toUpperCase()} 数据…</p>;

  const needle = q.trim().toLowerCase();
  const rowOf = (table: string, rows: number) => (
    <button key={table} className={s.tableRow} onClick={() => setOpen(table)}>
      <Icon name="table" size={13} className={s.tableIcon} />
      <span className={s.tableName}>{table.split(".")[1] ?? table}</span>
      <small>{num(rows)}</small>
    </button>
  );
  const found = [...all].filter((t) => t.split(".")[1].toLowerCase().includes(needle));
  const sizes = new Map(apps.flatMap((a) => a.tables.map((t) => [t.table, t.rows] as const)));

  return (
    <div className={s.wrap}>
      <p className={s.quiet}>这里是本地快照。Agent 查询的是线上 Salesforce，数据可能略有不同。</p>
      <label className={s.search}>
        <Icon name="search" size={14} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索对象，如 Contact" />
      </label>
      {needle ? (
        <section className={s.group}>
          {found.map((t) => rowOf(t, sizes.get(t) ?? 0))}
          {!found.length && <p className={s.quiet}>没有这个对象。要搜索记录，请先打开一个对象。</p>}
        </section>
      ) : (
        apps.map((a) => {
          const isOpen = fold[a.app] ?? false;
          return (
            <section key={a.app} className={s.group}>
              <button className={s.appHead} onClick={() => setFold((f) => ({ ...f, [a.app]: !isOpen }))}>
                <Icon name="arrow" size={11} className={isOpen ? s.chevOpen : s.chev} />
                <b>{MODULE_LABEL[a.app] ?? a.app}</b>
                <small>
                  {a.tables.length} 个对象 · {num(a.tables.reduce((n, t) => n + t.rows, 0))} 行
                </small>
              </button>
              {isOpen && <div className={s.tables}>{a.tables.map((t) => rowOf(t.table, t.rows))}</div>}
            </section>
          );
        })
      )}
    </div>
  );
}

function TableView({
  table,
  orgType,
  onBack,
}: {
  table: string;
  orgType: OrgType;
  onBack: () => void;
}) {
  const [page, setPage] = useState<DbPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [err, setErr] = useState("");

  const dialog = useRef<HTMLDialogElement>(null);
  const [focus, inspect] = useState<number | null>(null);
  const [hidden, hide] = useState<string[]>([]);
  const [wide, expand] = useState(false);

  useEffect(() => {
    let active = true;
    setErr("");
    setPage(null);
    inspect(null);
    getDbTable({ table, org: orgType, offset, limit: PAGE, q: query })
      .then((data) => {
        if (active) setPage(data);
      })
      .catch((e) => {
        if (active) setErr(String(e));
      });
    return () => {
      active = false;
    };
  }, [table, orgType, offset, query]);

  const rank = (c: string) => (c === "Id" || c === "id" ? 0 : /(Date|Time)$/i.test(c) ? 2 : 1);
  const allCols = page ? [...page.columns].sort((a, b) => rank(a) - rank(b)) : [];
  const cols = allCols.filter((c) => !hidden.includes(c));
  const at = page?.offset ?? 0;
  const row = focus === null ? null : page?.rows[focus];
  const openRow = (i: number) => {
    inspect(i);
    if (!dialog.current?.open) dialog.current?.showModal();
  };
  const close = () => {
    dialog.current?.close();
    inspect(null);
    expand(false);
  };

  const view = (
    <div className={s.viewer}>
      <div className={s.detailHead}>
        <button
          className={s.back}
          onClick={() => {
            close();
            onBack();
          }}
          aria-label="返回"
        >
          <Icon name="arrow" size={13} />
        </button>
        <code>{table.split(".")[1] ?? table}</code>
        <span className={s.grow} />
        {page && <small>{num(page.total)} 行</small>}
        <button
          className={s.action}
          onClick={() => {
            if (wide) close();
            else {
              expand(true);
              dialog.current?.showModal();
            }
          }}
        >
          {wide ? "退出全屏" : "全屏"}
        </button>
      </div>

      <div className={s.toolbar}>
        <label className={s.search}>
          <Icon name="search" size={14} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="按文字或 ID 筛选，回车确认"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                setOffset(0);
                setQuery(q.trim());
              }
            }}
          />
        </label>
        {page && page.total > PAGE && (
          <span className={s.pager}>
            <button disabled={at === 0} onClick={() => setOffset(0)} aria-label="第一页">
              «
            </button>
            <button disabled={at === 0} onClick={() => setOffset(Math.max(0, at - PAGE))} aria-label="上一页">
              ‹
            </button>
            <small>
              {num(at + 1)}–{num(Math.min(at + PAGE, page.total))}
            </small>
            <button disabled={at + PAGE >= page.total} onClick={() => setOffset(at + PAGE)} aria-label="下一页">
              ›
            </button>
            <button disabled={at + PAGE >= page.total} onClick={() => setOffset(Math.floor((page.total - 1) / PAGE) * PAGE)} aria-label="最后一页">
              »
            </button>
          </span>
        )}
      </div>

      <details className={s.columns}>
        <summary>
          显示 {cols.length} / {allCols.length} 列 · 点击行查看完整记录
        </summary>
        <button className={s.action} onClick={() => hide([])}>
          全部显示
        </button>
        {allCols.map((c, i) => (
          <label key={c}>
            <input
              type="checkbox"
              disabled={i === 0}
              checked={!hidden.includes(c)}
              onChange={(e) => hide(e.target.checked ? hidden.filter((v) => v !== c) : [...hidden, c])}
            />
            {c}
          </label>
        ))}
      </details>
      {err ? (
        <p className={s.quiet}>{err}</p>
      ) : !page ? (
        <p className={s.quiet}>加载中…</p>
      ) : !page.rows.length ? (
        <p className={s.quiet}>没有匹配的记录</p>
      ) : (
        <div className={s.scroll}>
          <table className={s.grid}>
            <thead>
              <tr>
                <th />
                {cols.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {page.rows.map((r, i) => {
                const id = rowId(r);
                return (
                  <tr
                    key={id || i}
                    tabIndex={0}
                    onClick={() => openRow(i)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") openRow(i);
                    }}
                  >
                    <td className={s.gutter}>{at + i + 1}</td>
                    {cols.map((c) => (
                      <td key={c} title={cell(r[c])}>
                        {short(r[c])}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

  return (
    <>
      {!wide && view}
      <dialog
        ref={dialog}
        className={s.modal}
        aria-label="记录浏览"
        onClose={() => {
          expand(false);
          inspect(null);
        }}
        onCancel={(e) => {
          if (wide && row) {
            e.preventDefault();
            inspect(null);
          }
        }}
      >
        {wide && view}
        {row && focus !== null && (
          <article className={s.record} key={focus}>
            <header>
              <b>
                {table.split(".").pop()} · 第 {at + focus + 1} 行
              </b>
              <button disabled={focus === 0} onClick={() => inspect(focus - 1)}>
                上一条
              </button>
              <button disabled={focus + 1 === (page?.rows.length ?? 0)} onClick={() => inspect(focus + 1)}>
                下一条
              </button>
              <button onClick={() => (wide ? inspect(null) : close())}>返回</button>
            </header>
            <dl>
              {allCols.map((c) => (
                <div key={c}>
                  <dt>{c}</dt>
                  <dd>{cell(row[c])}</dd>
                </div>
              ))}
            </dl>
          </article>
        )}
      </dialog>
    </>
  );
}
