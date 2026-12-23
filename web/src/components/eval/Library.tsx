"use client";

import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { listTasks, SPLITS, type OrgType, type Split, type TaskRow } from "@/lib/api";
import { Count, Segmented } from "../ui/Motion";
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
type Tier = "dev" | "test" | "full";

const TIERS: Record<Tier, { name: string; use: string }> = {
  dev: { name: "Quick check", use: "5 per category. For trying a change." },
  test: { name: "Full comparison", use: "20 per category. For comparing versions." },
  full: { name: "Everything", use: "All 22 categories of the benchmark." },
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

  useEffect(() => setBank({}), [fresh]);
  // One set of 2,140 tasks is loaded at a time. A search needs all four.
  const missing = (needle ? SPLITS : [split]).filter((x) => !bank[x]).join();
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
    const ranked = (set: Tier) => all.filter((t) => t.core?.set === set).sort((a, b) => a.core!.rank - b.core!.rank);
    return { dev: ranked("dev"), test: ranked("test"), full: all.filter((t) => t.revisedFrom == null) };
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
    return SPLITS.flatMap((x) => bank[x] ?? [])
      .filter((t) => [t.id, t.task, t.query].some((v) => v.toLowerCase().includes(needle)))
      .sort((a, b) => order(a) - order(b));
  }, [needle, category, base, bank, split]);

  useEffect(() => {
    onSelection({
      count: rows.length,
      name: needle ? "search results" : category ? `${category.replaceAll("_", " ")} in ${TIERS[tier].name.toLowerCase()}` : TIERS[tier].name.toLowerCase(),
      split,
      category: category || (tier === "full" ? "all" : "core12"),
      perCategory: category || tier === "full" ? 0 : tier === "dev" ? 5 : 20,
      ids: category ? rows.map((t) => t.id) : undefined,
      blocked: needle ? "Clear the search to run a set, or open one task" : undefined,
    });
  }, [rows, needle, category, tier, split]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => { setCategory(""); setLimit(PAGE); };
  const loaded = !!bank[split];
  const done = rows.filter((t) => t.last_run).length;

  return (
    <div className={s.library}>
      <h1>How well does the agent do?</h1>
      <p className={s.intro}>Choose a set of CRMArena-Pro tasks and run it below. The results show where the agent is right, where it fails and why.</p>

      <div className={s.scope}>
        <Segmented label="Company data" value={org} onChange={(v) => { setOrg(v); reset(); }} options={[["b2b", "B2B company"], ["b2c", "B2C company"]]} />
        <Segmented label="Conversation" value={talk} onChange={(v) => { setTalk(v); reset(); }} options={[["single", "One question"], ["chat", "Simulated customer"]]} />
      </div>
      <div className={s.tiers} role="group" aria-label="Task set">
        {(Object.keys(TIERS) as Tier[]).map((k) => (
          <button key={k} aria-pressed={k === tier} onClick={() => { setTier(k); reset(); }}>
            {k === tier && <motion.i layoutId="tier" className={s.tierOn} />}
            <span>
              <b>{TIERS[k].name}</b>
              <strong><Count value={tiers[k].length} format={(v) => Math.round(v).toLocaleString()} /><small> tasks</small></strong>
              <em>{TIERS[k].use}</em>
            </span>
          </button>
        ))}
      </div>

      <div className={s.find}>
        <label>
          <Icon name="search" size={15} />
          <input value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} placeholder="Search all 8,560 tasks by words, id or category" aria-label="Search tasks" />
        </label>
      </div>
      {!needle && (
        <div className={s.chips} role="group" aria-label="Task category">
          <button aria-pressed={!category} onClick={reset}>All categories</button>
          {categories.map(([name, n]) => (
            <button key={name} aria-pressed={name === category} onClick={() => { setCategory(name === category ? "" : name); setLimit(PAGE); }}>
              {name.replaceAll("_", " ")} <small>{n}</small>
            </button>
          ))}
        </div>
      )}

      <p className={s.count}>
        {!loaded ? "Loading tasks…" : needle && missing ? "Searching…" : `${rows.length.toLocaleString()} ${needle ? "matches" : "tasks"}${done ? ` · ${done} already tried` : ""}`}
      </p>
      <ul className={s.list}>
        {rows.slice(0, limit).map((t) => (
          <li key={t.id}>
            <button className={s.item} onClick={() => onOpen(t.id)}>
              <Mark score={t.last_run?.score} />
              <span className={s.itemText}>
                <span className={s.promptText}>{t.query}</span>
                <span className={s.itemSub}>
                  <span>{t.task.replaceAll("_", " ")}</span>
                  {t.revisedFrom != null && <span title={`Corrected from task ${t.revisedFrom}`}>reviewed question</span>}
                  <code>{t.id}</code>
                </span>
              </span>
              <Icon name="arrow" size={13} className={s.chev} />
            </button>
          </li>
        ))}
        {loaded && !rows.length && !missing && <li className={s.none}>No task matches.</li>}
      </ul>
      {limit < rows.length && <button className={s.more} onClick={() => setLimit(limit + 60)}>Show more · {limit} of {rows.length.toLocaleString()}</button>}
    </div>
  );
}

export function Mark({ score, error, dim }: { score?: number | null; error?: boolean; dim?: boolean }) {
  const kind = score == null ? "markNone" : score >= 1 ? "markOk" : score > 0 ? "markPart" : error ? "markErr" : "markBad";
  const name = score == null ? "Not run" : score >= 1 ? "Correct" : score > 0 ? `Partly correct, ${score.toFixed(2)}` : error ? "Run failed" : "Wrong";
  return (
    <span className={`${s.mark} ${s[kind]} ${dim ? s.markDim : ""}`} title={name} aria-label={name} role="img">
      {score == null ? null : score >= 1 ? <Icon name="check" size={12} /> : score > 0 ? score.toFixed(1) : error ? "!" : <Icon name="x" size={12} />}
    </span>
  );
}
