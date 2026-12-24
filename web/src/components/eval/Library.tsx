"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { codeOf, titleOf, zh, introOf } from "@/lib/evaluationZh";
import Forest from "./Forest";
import { motion } from "motion/react";
import { listTasks, type OrgType, type Split, type TaskRow } from "@/lib/api";
import { Segmented } from "../ui/Motion";
import Icon from "../ui/Icon";
import s from "./Eval.module.css";

export type Selection = {
  count: number;
  name: string;
  split: Split;
  category: string;
  perCategory?: number;
  /** Set when the selection is not one of the named sets. */
  ids?: string[];
  /** Why the selection cannot be run as a set. */
  blocked?: string;
};
type Tier = "dev" | "combined" | "test" | "full";

const TIERS: Record<Tier, { name: string; use: string }> = {
  dev: { name: "回归集", use: "每类 5 题，日常检查" },
  combined: { name: "扩展集", use: "每类 10 题，更细的诊断" },
  test: { name: "测试集", use: "每类 20 题，版本对比" },
  full: { name: "全部原题", use: "覆盖全部 22 类" },
};
const PAGE = 30;

export default function Library({ fresh, onSelection, onOpen, onError }: {
  /** Changes when a task was run, to load the last scores again. */
  fresh?: string;
  onSelection: (q: Selection) => void;
  onOpen: (id: string) => void;
  onError: (e: unknown) => void;
}) {
  const [org, setOrg] = useState<OrgType>("b2b");
  const [talk, setTalk] = useState<"single" | "chat">("single");
  const [tier, setTier] = useState<Tier>("dev");
  const [category, setCategory] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [bank, setBank] = useState<Partial<Record<Split, TaskRow[]>>>({});
  const split: Split = talk === "chat" ? `${org}_interactive` : org;
  const needle = q.trim().toLowerCase();
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || (e.target as HTMLElement).closest("input, textarea, select") || !search.current?.offsetParent) return;
      e.preventDefault();
      search.current.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => setBank({}), [fresh]);
  // Search only the active set.
  const missing = [split].filter((x) => !bank[x]).join();
  useEffect(() => {
    if (!missing) return;
    let current = true;
    for (const x of missing.split(",") as Split[]) {
      listTasks(x).then((rows) => { if (current) setBank((old) => ({ ...old, [x]: rows })); }).catch((e) => { if (current) onError(e); });
    }
    return () => { current = false; };
  }, [missing]); // eslint-disable-line react-hooks/exhaustive-deps

  const tiers = useMemo(() => {
    const all = bank[split] ?? [];
    const ranked = (set: "dev" | "extension" | "test") => all.filter((t) => t.core?.set === set).sort((a, b) => a.core!.rank - b.core!.rank);
    return { dev: ranked("dev"), combined: [...ranked("dev"), ...ranked("extension")], test: ranked("test"), full: all.filter((t) => t.revisedFrom == null && t.idx < 20000) };
  }, [bank, split]);
  const base = tiers[tier];
  const categories = useMemo(() => {
    const by = new Map<string, number>();
    for (const t of base) by.set(t.task, (by.get(t.task) ?? 0) + 1);
    return [...by].sort((a, b) => a[0].localeCompare(b[0]));
  }, [base]);
  const rows = useMemo(() => {
    if (!needle) return category ? base.filter((t) => t.task === category) : base;
    const order = (t: TaskRow) => (t.id === needle ? 0 : String(t.idx) === needle ? 1 : 2) * 2 + (t.split === split ? 0 : 1);
    return base
      .filter((t) => [t.id, t.task, t.query, codeOf(t.task, t.id), zh(t.id) ?? ""].some((v) => v.toLowerCase().includes(needle)))
      .sort((a, b) => order(a) - order(b));
  }, [needle, category, base, bank, split]);

  useEffect(() => {
    onSelection({
      count: rows.length,
      name: needle ? "搜索结果" : category ? `${TIERS[tier].name} · ${titleOf(category)}` : TIERS[tier].name.toLowerCase(),
      split,
      category: category || (tier === "full" ? "all" : "core12"),
      perCategory: category || tier === "full" ? 0 : tier === "dev" ? 5 : tier === "combined" ? 10 : 20,
      ids: category ? rows.map((t) => t.id) : undefined,
      blocked: needle ? "清空搜索后可批量运行" : undefined,
    });
  }, [rows, needle, category, tier, split]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => { setCategory(""); setLimit(PAGE); };
  const loaded = !!bank[split];
  const done = rows.filter((t) => t.last_run).length;

  return (
    <div className={s.library}>
      <h1>题库</h1>
      <div className={s.stage}>
        {!loaded ? <div className={s.stageWait} /> : tier === "full"
          ? <p className={s.stageNote}>全部原题共 {base.length.toLocaleString()} 道，按分类浏览或直接搜索。</p>
          : <Forest key={`${split}-${tier}`} legend="一棵树是一道题，点击打开" onOpen={onOpen}
              trees={base.map((t) => ({ id: t.id, code: codeOf(t.task, t.id), task: t.task, text: zh(t.id) ?? t.query, score: t.last_run?.score, height: t.last_run ? 0.25 + t.last_run.score * 0.75 : 0.1 }))} />}
      </div>
      <div className={s.scope}>
        <Segmented label="业务场景" value={org} onChange={(v) => { setOrg(v); if (tier === "combined") setTier("dev"); reset(); }} options={[["b2b", "B2B 企业"], ["b2c", "B2C 消费者"]]} />
        <Segmented label="对话模式" value={talk} onChange={(v) => { setTalk(v); if (tier === "combined") setTier("dev"); reset(); }} options={[["single", "单轮"], ["chat", "多轮"]]} />
      </div>
      <div className={s.tiers} role="group" aria-label="题集">
        {(Object.keys(TIERS) as Tier[]).filter(k => k !== "combined" || split === "b2b").map((k) => (
          <button key={k} aria-pressed={k === tier} onClick={() => { setTier(k); reset(); }}>
            {k === tier && <motion.i layoutId="tier" className={s.tierOn} />}
            <span>
              <b>{TIERS[k].name}</b>
              <strong>{loaded ? tiers[k].length.toLocaleString() : "—"}<small> 题</small></strong>
              <em>{TIERS[k].use}</em>
            </span>
          </button>
        ))}
      </div>

      <div className={s.find}>
        <label>
          <Icon name="search" size={15} />
          <input ref={search} value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} placeholder="搜索编号（如 工单分派-1）或关键词" aria-label="搜索题目" />
          <kbd>/</kbd>
        </label>
      </div>
      {!needle && (
        <div className={s.chips} role="group" aria-label="题目分类">
          <button aria-pressed={!category} onClick={reset}>全部</button>
          {categories.map(([name, n]) => (
            <button key={name} aria-pressed={name === category} onClick={() => { setCategory(name === category ? "" : name); setLimit(PAGE); }}>
              {titleOf(name)} <small>{n}</small>
            </button>
          ))}
        </div>
      )}

      {category && !needle && <p className={s.difficulty}><b>难在哪</b>{introOf(category)}</p>}
      <p className={s.count}>
        {!loaded ? "加载中…" : needle && missing ? "搜索中…" : `${rows.length.toLocaleString()} 题${done ? ` · 已运行 ${done} 题` : ""}`}
      </p>
      <ul className={s.list}>
        {rows.slice(0, limit).map((t) => (
          <li key={t.id}>
            <button className={s.item} onClick={() => onOpen(t.id)}>
              <Mark score={t.last_run?.score} />
              <span className={s.itemText}>
                <span className={s.promptText}>{zh(t.id) ?? t.query}</span>
                <span className={s.itemSub}>
                  <span>{codeOf(t.task, t.id)}</span>
                  {t.idx >= 20000 && <span>扩展题</span>}
                  {t.revisedFrom != null && <span title={`修订自 ${t.revisedFrom}`}>修订题</span>}
                  <code>{t.id}</code>
                </span>
              </span>
              <Icon name="arrow" size={13} className={s.chev} />
            </button>
          </li>
        ))}
        {loaded && !rows.length && !missing && <li className={s.none}>未找到题目。</li>}
      </ul>
      {limit < rows.length && <button className={s.more} onClick={() => setLimit(limit + 60)}>加载更多 · {limit} / {rows.length.toLocaleString()}</button>}
    </div>
  );
}

export function Mark({ score, error, dim }: { score?: number | null; error?: boolean; dim?: boolean }) {
  const kind = score == null ? "markNone" : score >= 1 ? "markOk" : score > 0 ? "markPart" : error ? "markErr" : "markBad";
  const name = score == null ? "未运行" : score >= 1 ? "满分" : score > 0 ? `部分得分 ${score.toFixed(2)}` : error ? "执行异常" : "零分";
  return (
    <span className={`${s.mark} ${s[kind]} ${dim ? s.markDim : ""}`} title={name} aria-label={name} role="img">
      {score == null ? null : score >= 1 ? <Icon name="check" size={12} /> : score > 0 ? score.toFixed(1) : error ? "!" : <Icon name="x" size={12} />}
    </span>
  );
}
