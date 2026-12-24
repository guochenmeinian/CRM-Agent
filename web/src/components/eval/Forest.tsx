"use client";

import { useState } from "react";
import s from "./Forest.module.css";

export type Tree = {
  id: string;
  /** Readable number, e.g. 工单分派-1. */
  code: string;
  /** Category. Trees of one category stand together. */
  task: string;
  text: string;
  /** Empty when the task has not been run. */
  score?: number | null;
  /** 0 to 1. */
  height: number;
  note?: string;
};

const tone = (v?: number | null) => (v == null ? s.open : v >= 1 ? s.ok : v > 0 ? s.part : s.bad);
const wordOf = (v?: number | null) => (v == null ? "未运行" : v >= 1 ? "满分" : v > 0 ? "部分得分" : "零分");

/** One tree per task, grouped by category. Trees near the pointer lean towards it, and a click opens the task. */
export default function Forest({ trees, legend, active, onOpen }: { trees: Tree[]; legend: string; active?: string; onOpen: (id: string) => void }) {
  const [at, setAt] = useState(-1);
  const groups = new Map<string, Tree[]>();
  for (const t of trees) groups.set(t.task, [...(groups.get(t.task) ?? []), t]);
  const line = [...groups.values()].flat();
  const near = line[at];
  let i = -1;
  return (
    <figure className={s.forest} onPointerLeave={() => setAt(-1)}>
      <div className={s.ground}>
        {[...groups].map(([task, list]) => (
          <div key={task} className={s.grove} style={{ flexGrow: list.length }}>
            {list.map((t) => {
              const n = ++i;
              const lift = at < 0 ? 0 : Math.max(0, 1 - Math.abs(n - at) / 5);
              return (
                <button key={t.id} type="button" tabIndex={-1} className={`${s.tree} ${tone(t.score)} ${t.id === active ? s.active : ""}`} aria-label={`${t.code}，${wordOf(t.score)}：${t.text}`}
                  onPointerEnter={() => setAt(n)} onClick={() => onOpen(t.id)}>
                  <i style={{ height: `${18 + t.height * 62 + lift * 20}%`, animationDelay: `${Math.min(700, n * 6)}ms` }} />
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <figcaption>
        {near ? <><b>{near.code}</b><span>{near.text}</span><em>{[wordOf(near.score), near.note].filter(Boolean).join(" · ")}</em></>
          : <><span>{legend}</span><em className={s.key}><i className={s.ok} />满分<i className={s.part} />部分得分<i className={s.bad} />零分</em></>}
      </figcaption>
    </figure>
  );
}
