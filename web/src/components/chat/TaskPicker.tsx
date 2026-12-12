"use client";

import { useMemo, useState } from "react";
import type { TaskRow } from "@/lib/api";
import Drawer, { Loading } from "../ui/Drawer";
import Icon from "../ui/Icon";
import s from "./TaskPicker.module.css";

/* 选一道题（当前这个人的）：点一道就在对话里打开它，按发送才开始跑。批量跑在评测页。 */

const PAGE = 60;

export default function TaskPicker({ tasks, current, onPick, onClose }: {
  tasks: TaskRow[] | null;
  current: string | null;
  onPick: (taskId: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (tasks ?? []).filter(t => !needle || t.instruction.toLowerCase().includes(needle) || t.task_id.includes(needle));
  }, [tasks, q]);

  return (
    <Drawer panel onClose={onClose} head={<span className={s.headIcon}><Icon name="grid" size={18} /></span>}
      title="选一道题" sub={tasks ? `${tasks.length} 道` : undefined}>
      <div className={s.toolbar}>
        <label className={s.search}>
          <Icon name="search" size={15} />
          <input value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} placeholder="搜索题目或题号" autoFocus />
        </label>
      </div>
      {!tasks && <Loading />}
      <ul className={s.list}>
        {shown.slice(0, limit).map((t, i) => {
          const last = t.last_run;
          return (
            <li key={t.task_id} style={{ animationDelay: `${Math.min(i, 16) * 18}ms` }}>
              <button className={`${s.card} ${t.task_id === current ? s.cardCurrent : ""}`} onClick={() => onPick(t.task_id)}>
                <div className={s.cardBody}>
                  <span className={s.who}>
                    <span className={s.meta}>
                      {t.difficulty != null && <span>难度 {t.difficulty}</span>}
                      {t.apps.map(a => <span key={a}>{a}</span>)}
                    </span>
                    {t.task_id === current && <em className={s.nowTag}>当前</em>}
                    <span className={s.grow} />
                    {last && (
                      <span className={s.evalTag} title={`${last.model} · ${last.checks_passed}/${last.checks_total}`}>
                        <i className={last.passed ? s.okDot : s.noDot} />{last.passed ? "上次通过" : "上次没通过"}
                      </span>
                    )}
                  </span>
                  <p>{t.instruction}</p>
                  <span className={s.meta}><code>{t.task_id}</code></span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {tasks && shown.length === 0 && <p className={s.empty}>没有匹配的题目</p>}
      {shown.length > limit && <button className={s.more} onClick={() => setLimit(l => l + PAGE)}>再显示 {Math.min(PAGE, shown.length - limit)} 道</button>}
    </Drawer>
  );
}
