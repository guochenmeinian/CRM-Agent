"use client";

import { codeOf, titleOf, zh } from "@/lib/evaluationZh";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import { getBatches, listRecent, SPLIT_LABEL, type Batch, type Batches, type RunSummary, type Split } from "@/lib/api";
import { harnessLabel } from "../ui/HarnessPicker";
import History, { threadsOf } from "../ui/History";
import Sidebar from "../ui/Sidebar";
import s from "./Eval.module.css";
import sh from "../ui/Shell.module.css";

export const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`);
/** Local time as 12-23 14:37. */
export const day = (t: string) => {
  const d = new Date(t);
  const two = (n: number) => String(n).padStart(2, "0");
  return Number.isNaN(+d) ? "" : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
export const active = (b: Batch) => b.status === "running" || b.status === "queued";
export const setName = (b: Batch) =>
  b.task_category === "core12" ? (b.total <= 60 ? "回归集" : b.total === 120 ? "扩展集" : "测试集")
    : b.task_category === "all" ? "全部类别" : b.task_category === "custom" ? "自选题目" : titleOf(b.task_category);

/** Runs of a set, refreshed while one is in progress. */
export function useBatches(onError: (e: unknown) => void) {
  const [data, setData] = useState<Batches | null>(null);
  const load = useCallback(() => getBatches().then(setData), []);
  useEffect(() => { load().catch(onError); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = data?.batches.some(active) ?? false;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => load().catch(() => undefined), 2500);
    return () => clearInterval(t);
  }, [busy, load]);
  return { data, load };
}

const SHOWN = 2;
const modelName = (b: { model: string }) => b.model.split("/").pop() ?? b.model;
const KIND: Partial<Record<Split, string>> = { b2c: "B2C", b2b_interactive: "多轮", b2c_interactive: "B2C 多轮" };

/** Which attempt at its task each run is, oldest first. */
function attemptsOf(runs: RunSummary[]) {
  const seen = new Map<string, number>();
  const out = new Map<string, number>();
  for (const r of [...runs].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const n = (seen.get(r.task_id) ?? 0) + 1;
    seen.set(r.task_id, n);
    out.set(r.run_id, n);
  }
  return out;
}

/** The same list on every evaluation page: runs of a set above, single tasks below. */
export default function EvalSidebar({ open, onToggle, batches, batch, run, fresh, onDeleted, onError }: {
  open: boolean; onToggle: () => void;
  batches: Batch[];
  batch?: string;
  run?: string;
  /** Changes when a single task was run, to load the list again. */
  fresh?: unknown;
  onDeleted?: (ids: string[]) => void;
  onError: (e: unknown) => void;
}) {
  const router = useRouter();
  const [recent, setRecent] = useState<RunSummary[]>([]);
  const refresh = useCallback(() => { listRecent().then(setRecent).catch(() => undefined); }, []);
  useEffect(refresh, [refresh, fresh]);
  const singles = threadsOf(recent, false);
  const attempts = attemptsOf(singles);
  return (
    <Sidebar open={open} onToggle={onToggle} page="eval">
      <div className={sh.history}>
        <div className={sh.historyTitle}>
          <span>最近评测</span>
          {batches.length > SHOWN && <button onClick={() => router.push("/eval/batch")}>全部 {batches.length} 条</button>}
        </div>
        {!batches.length && <div className={sh.historyEmpty}>暂无记录</div>}
        {batches.slice(0, SHOWN).map((b) => (
          <div key={b.tag} className={`${sh.historyItem} ${s.batchItem} ${b.tag === batch ? sh.historyActive : ""}`}>
            {b.tag === batch && <motion.i layoutId="history-batch" className={sh.navPill} />}
            <button className={sh.historyOpen} aria-current={b.tag === batch || undefined} title={`${b.model} · ${SPLIT_LABEL[b.split]} · ${day(b.created_at)}`} onClick={() => router.push(`/eval/batch?run=${encodeURIComponent(b.tag)}`)}>
              {harnessLabel(b.harness)}
              <small>{modelName(b)} · {setName(b)}</small>
            </button>
            {active(b) ? <i className={s.spin} /> : <b className={s.histScore}>{b.n ? pct(b.score) : "—"}</b>}
          </div>
        ))}
        <div className={s.sideGap} />
        <History
          title="单题记录" empty="暂无记录" icon="file"
          items={singles} active={run}
          label={(r) => (
            <span className={s.runLabel} title={[zh(r.task_id), harnessLabel(r.harness), modelName(r), day(r.created_at)].filter(Boolean).join(" · ")}>
              {codeOf(r.task, r.task_id)}<small>#{attempts.get(r.run_id)}{KIND[r.split] && ` · ${KIND[r.split]}`}</small>
              {r.score != null && <i className={r.score >= 1 ? s.up : r.score > 0 ? "" : s.down} aria-label={r.score >= 1 ? "满分" : r.score > 0 ? "部分得分" : "零分"}>{r.score >= 1 ? "✓" : r.score > 0 ? "◐" : "✗"}</i>}
            </span>
          )}
          onOpen={(id) => router.push(`/eval?run=${id}`)}
          onDeleted={(ids) => { refresh(); onDeleted?.(ids); }}
          onError={onError}
        />
      </div>
    </Sidebar>
  );
}

export function EvalTabs({ on }: { on: "tasks" | "results" }) {
  const router = useRouter();
  return (
    <nav className={s.tabs} aria-label="评测">
      {([["tasks", "题库", "/eval"], ["results", "评测记录", "/eval/batch"]] as const).map(([k, text, href]) => (
        <button key={k} aria-current={on === k ? "page" : undefined} onClick={() => router.push(href)}>
          <span>{text}{on === k && <motion.i layoutId="eval-tab" />}</span>
        </button>
      ))}
    </nav>
  );
}
