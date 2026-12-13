"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { TaskRow } from "@/lib/api";
import Icon from "../ui/Icon";
import s from "./Questions.module.css";

/* 题目页的首屏：这个人的全部题目一览。按场景分组（同一场景的几道是同一件事的变体），上面是难度和用到的应用的分布。点一道就打开它。 */

/** 评测页顶上的切换：单题（对话界面跑一道）/ 批量（一批题的评测和对比） */
export function QuizTabs({ on }: { on: "one" | "batch" }) {
  return (
    <nav className={s.tabs}>
      <Link href="/eval" className={on === "one" ? s.tabOn : ""}>单题</Link>
      <Link href="/eval/batch" className={on === "batch" ? s.tabOn : ""}>批量</Link>
    </nav>
  );
}

const scenarioOf = (id: string) => id.split("_")[0];

export default function Questions({ name, tasks, current, onPick, onClose }: {
  name: string; tasks: TaskRow[]; current: string | null; onPick: (id: string) => void; onClose?: () => void;
}) {
  // 点难度或应用只看那一部分，再点一下取消
  const [level, setLevel] = useState<number | null>(null);
  const [app, setApp] = useState<string | null>(null);
  const shown = tasks.filter(t => (level == null || t.difficulty === level) && (!app || t.apps.includes(app)));
  const { groups } = useMemo(() => {
    const groups = new Map<string, TaskRow[]>();
    for (const t of shown) groups.set(scenarioOf(t.task_id), [...(groups.get(scenarioOf(t.task_id)) ?? []), t]);
    return { groups: [...groups.entries()] };
  }, [shown]);
  const { scenarioN, byDiff, byApp, passed, ran } = useMemo(() => {
    const groups = new Map<string, TaskRow[]>();
    for (const t of tasks) groups.set(scenarioOf(t.task_id), [...(groups.get(scenarioOf(t.task_id)) ?? []), t]);
    const byDiff = [1, 2, 3].map(d => tasks.filter(t => t.difficulty === d).length);
    const apps = new Map<string, number>();
    for (const t of tasks) for (const a of t.apps) apps.set(a, (apps.get(a) ?? 0) + 1);
    const byApp = [...apps.entries()].sort((a, b) => b[1] - a[1]);
    const ran = tasks.filter(t => t.last_run).length;
    const passed = tasks.filter(t => t.last_run?.passed).length;
    return { scenarioN: groups.size, byDiff, byApp, passed, ran };
  }, [tasks]);
  const max = Math.max(1, ...byDiff);

  return (
    <section className={s.card}>
      <header className={s.head}>
        <Icon name="grid" size={16} />
        <b>{name} 的题目</b>
        <small>{tasks.length} 道 · {scenarioN} 个场景{ran ? ` · 跑过 ${ran} 道，通过 ${passed} 道` : ""}</small>
        <span className={s.grow} />
        {onClose && <button className={s.close} onClick={onClose} aria-label="关闭"><Icon name="x" size={14} /></button>}
      </header>

      <div className={s.stats}>
        <div className={s.diff}>
          {byDiff.map((n, i) => (
            <button key={i} className={`${s.bar} ${level === i + 1 ? s.barOn : ""}`} onClick={() => setLevel(l => (l === i + 1 ? null : i + 1))}>
              <span>难度 {i + 1}</span>
              <i style={{ width: `${(n / max) * 100}%` }} className={s[`d${i + 1}`]} />
              <em>{n}</em>
            </button>
          ))}
        </div>
        <div className={s.apps}>
          {byApp.map(([a, n]) => (
            <button key={a} className={app === a ? s.appOn : ""} onClick={() => setApp(x => (x === a ? null : a))}>{a}<em>{n}</em></button>
          ))}
        </div>
      </div>

      <ol className={s.groups}>
        {groups.map(([sc, ts]) => (
          <li key={sc}>
            <code className={s.sc}>{sc}</code>
            <ul>
              {ts.map(t => (
                <li key={t.task_id}>
                  <button className={`${s.row} ${t.task_id === current ? s.rowOn : ""}`} onClick={() => onPick(t.task_id)}>
                    <span className={`${s.dot} ${s[`d${t.difficulty ?? 0}`] ?? ""}`}>{t.difficulty ?? "?"}</span>
                    <span className={s.text}>{t.instruction}</span>
                    <span className={s.tags}>{t.apps.join(" · ")}</span>
                    {t.last_run && <i className={t.last_run.passed ? s.ok : s.no} title={t.last_run.passed ? "上次通过" : "上次没通过"} />}
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
        {!groups.length && <li className={s.none}>没有符合的题</li>}
      </ol>
    </section>
  );
}
