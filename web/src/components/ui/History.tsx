"use client";

import { useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { deleteThreads, type RunSummary } from "@/lib/api";
import Icon, { type IconName } from "./Icon";
import sh from "./Shell.module.css";

/** Saved conversations or single-task runs, newest first, one entry per thread. */
export function threadsOf(runs: RunSummary[], free: boolean): RunSummary[] {
  const roots = new Map<string, RunSummary>();
  for (const r of runs) {
    if (Boolean(r.free) !== free) continue;
    const id = r.thread || r.run_id;
    if (!r.parent || !roots.has(id)) roots.set(id, r);
  }
  return [...roots.values()];
}

/** `busy` maps a thread that is still running to its state. It stays in its place in the list and cannot be deleted. */
export default function History<T extends { run_id: string; thread?: string | null }>({ title, empty, icon, items, busy, active, label, onOpen, onDeleted, onError, add }: {
  title: string;
  empty: string;
  icon: IconName;
  items: T[];
  busy?: Map<string, string>;
  active?: string;
  label: (r: T) => ReactNode;
  onOpen: (id: string) => void;
  onDeleted: (ids: string[]) => void;
  onError: (e: unknown) => void;
  add?: ReactNode;
}) {
  const [armed, setArmed] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const idle = items.filter((r) => !busy?.has(r.thread || r.run_id));
  const all = picked.size === idle.length;

  async function remove(ids: string[], key: string) {
    if (armed !== key) return setArmed(key);
    setArmed("");
    try {
      await deleteThreads(ids);
      setPicked(new Set());
      setPicking(false);
      onDeleted(ids);
    } catch (e) {
      onError(e);
    }
  }

  function toggle(id: string) {
    setArmed("");
    setPicked((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <>
      <div className={sh.historyTitle}>
        <span>{title}</span>
        <span className={sh.grow} />
        {idle.length > 0 && (
          <button onClick={() => { setPicking((v) => !v); setPicked(new Set()); setArmed(""); }}>
            {picking ? "完成" : "管理"}
          </button>
        )}
        {add}
      </div>
      {!items.length && <div className={sh.historyEmpty}>{empty}</div>}
      <AnimatePresence initial={false}>
        {items.map((r) => {
          const id = r.run_id;
          const on = active === (r.thread || id);
          const state = busy?.get(r.thread || id);
          return (
            <motion.div
              key={id}
              layout="position"
              className={`${sh.historyItem} ${on ? sh.historyActive : ""}`}
              initial={{ opacity: 0, x: -16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -40, transition: { duration: 0.16 } }}
              onMouseLeave={() => armed === id && setArmed("")}
            >
              {on && <motion.i layoutId={`history-${icon}`} className={sh.navPill} />}
              {state ? <i className={sh.historyBusy} role="img" aria-label={state} title={state} /> : picking
                ? <input type="checkbox" aria-label="选择" checked={picked.has(id)} onChange={() => toggle(id)} />
                : <Icon name={icon} size={14} className={sh.historyIcon} />}
              <button className={sh.historyOpen} aria-current={on || undefined} onClick={() => (picking && !state ? toggle(id) : onOpen(id))}>
                {label(r)}
              </button>
              {!picking && !state && (
                <button className={sh.historyDel} data-armed={armed === id || undefined} aria-label={armed === id ? "确认删除" : "删除"} onClick={() => void remove([id], id)}>
                  {armed === id ? "确认删除？" : <Icon name="x" size={12} />}
                </button>
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>
      {picking && (
        <div className={sh.bulkBar}>
          <button onClick={() => { setArmed(""); setPicked(all ? new Set() : new Set(idle.map((r) => r.run_id))); }}>
            {all ? "取消全选" : "全选"}
          </button>
          <span className={sh.grow} />
          <button className={`${sh.bulkDel} ${armed === "bulk" ? sh.bulkArmed : ""}`} disabled={!picked.size} onMouseLeave={() => setArmed("")} onClick={() => void remove([...picked], "bulk")}>
            {armed === "bulk" ? `确认删除 ${picked.size} 条？` : `删除${picked.size ? ` (${picked.size})` : ""}`}
          </button>
        </div>
      )}
    </>
  );
}
