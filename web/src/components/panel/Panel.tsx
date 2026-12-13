"use client";

import { useEffect, useState, type PointerEvent } from "react";
import type { Check, RunRecord, TaskDetail } from "@/lib/api";
import { clampPanel, panelWidth, savePanelWidth } from "@/lib/panel";
import Icon from "../ui/Icon";
import Db from "./Db";
import Verify from "./Verify";
import s from "./Panel.module.css";

/* 右侧面板：题目、这个世界的全部数据（叠上题目放的数据和这段对话的改动）、判分结果。
 * 自由提问没有题目页和结果页，只有数据。 */

export type PanelTab = "task" | "data" | "tests";

export default function Panel({ task, graded, checks, answer, record, tab, onTab, onClose, trace }: {
  task: TaskDetail; graded: boolean; checks: Check[] | null; answer?: string; record: RunRecord | null; trace?: string | null;
  tab: PanelTab; onTab: (t: PanelTab) => void; onClose: () => void;
}) {
  const [w, setW] = useState(panelWidth);
  // 窗口变窄、侧栏展开时重新夹一下，不把对话区挤出去
  useEffect(() => {
    const fit = () => setW(panelWidth());
    window.addEventListener("resize", fit);
    const t = setTimeout(fit, 250);
    return () => { window.removeEventListener("resize", fit); clearTimeout(t); };
  }, []);
  // 拖左边缘调宽度，松手记下来；双击回到默认
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => setW(clampPanel(window.innerWidth - ev.clientX));
    const up = (ev: globalThis.PointerEvent) => {
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up);
      savePanelWidth(clampPanel(window.innerWidth - ev.clientX));
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
  };
  const sup = task.supervisor;
  if (!graded) tab = "data";
  const tabBtn = (t: PanelTab, label: string) => <button className={tab === t ? s.tabOn : ""} onClick={() => onTab(t)}>{label}</button>;
  return (
    <aside className={s.panel} style={{ width: w }}>
      <div className={s.grip} onPointerDown={drag} onDoubleClick={() => { localStorage.removeItem("oa.panelW"); setW(panelWidth()); }} role="separator" aria-orientation="vertical" />
      <div className={s.head}>
        <div className={s.tabs}>
          {graded && tabBtn("task", "题目")}
          {tabBtn("data", "数据")}
          {graded && tabBtn("tests", "结果")}
        </div>
        {trace && <a className={s.lf} href={trace} target="_blank" rel="noreferrer">Langfuse<Icon name="arrow" size={11} /></a>}
        <button className={s.close} onClick={onClose} aria-label="关闭"><Icon name="x" size={16} /></button>
      </div>
      <div className={s.body}>
        {tab === "task" ? (
          <div className={s.task}>
            <p className={s.instruction}>{task.instruction}</p>
            <dl className={s.meta}>
              <dt>主管</dt><dd>{sup.first_name} {sup.last_name}</dd>
              <dt>邮箱</dt><dd>{sup.email}</dd>
              <dt>电话</dt><dd>{sup.phone_number}</dd>
              <dt>时间</dt><dd>{task.datetime.replace("T", " ")}</dd>
              {task.difficulty != null && <><dt>难度</dt><dd>{task.difficulty}</dd></>}
              {task.apps?.length ? <><dt>应用</dt><dd>{task.apps.join("、")}</dd></> : null}
              <dt>题号</dt><dd><code>{task.task_id}</code></dd>
            </dl>
          </div>
        ) : tab === "data" ? <Db taskId={task.task_id} changes={record?.changes} />
          : checks?.length ? <Verify checks={checks} changes={record?.changes} answer={answer} expected={task.expected_answer} expectedFirst={task.expected_first} />
          : <p className={s.quiet}>还没有测试结果</p>}
      </div>
    </aside>
  );
}
