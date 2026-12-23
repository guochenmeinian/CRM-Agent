"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import { getBatches, listRecent, SPLIT_LABEL, type Batch, type Batches, type RunSummary } from "@/lib/api";
import { harnessLabel } from "../ui/HarnessPicker";
import History, { threadsOf } from "../ui/History";
import Icon from "../ui/Icon";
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
  b.task_category === "core12" ? (b.total <= 60 ? "Quick check" : "Full comparison")
    : b.task_category === "all" ? "All categories" : b.task_category === "custom" ? "Selected tasks" : b.task_category.replaceAll("_", " ");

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
  return (
    <Sidebar open={open} onToggle={onToggle} page="eval">
      <div className={sh.history}>
        <div className={sh.historyTitle}><span>Set runs</span></div>
        {!batches.length && <div className={sh.historyEmpty}>No set runs yet</div>}
        {batches.map((b) => (
          <div key={b.tag} className={`${sh.historyItem} ${s.batchItem} ${b.tag === batch ? sh.historyActive : ""}`}>
            {b.tag === batch && <motion.i layoutId="history-batch" className={sh.navPill} />}
            <button className={sh.historyOpen} aria-current={b.tag === batch || undefined} title={`${b.model} · ${SPLIT_LABEL[b.split]}`} onClick={() => router.push(`/eval/batch?run=${encodeURIComponent(b.tag)}`)}>
              {harnessLabel(b.harness)}
              <small>{setName(b)} · {day(b.created_at)}</small>
            </button>
            {active(b) ? <i className={s.spin} /> : <b className={s.histScore}>{b.n ? pct(b.score) : "—"}</b>}
          </div>
        ))}
        <div className={s.sideGap} />
        <History
          title="Single tasks" empty="No single tasks yet" icon="file"
          items={threadsOf(recent, false)} active={run}
          label={(r) => <>{r.score == null ? "" : r.score >= 1 ? "✓ " : r.score > 0 ? "◐ " : "✗ "}{r.task.replaceAll("_", " ")}</>}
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
    <nav className={s.tabs} aria-label="Evaluation">
      {([["tasks", "Choose tasks", "/eval"], ["results", "Results", "/eval/batch"]] as const).map(([k, text, href], i) => (
        <button key={k} aria-current={on === k ? "page" : undefined} onClick={() => router.push(href)}>
          {i > 0 && <Icon name="arrow" size={12} />}
          <span>{text}{on === k && <motion.i layoutId="eval-tab" />}</span>
        </button>
      ))}
    </nav>
  );
}
