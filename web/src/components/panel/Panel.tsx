"use client";

import { useEffect, useState, type PointerEvent } from "react";
import { METRIC_LABEL, SKILL_LABEL, SPLIT_LABEL, type OrgType, type RunRecord, type TaskDetail } from "@/lib/api";
import { clampPanel, PANEL_KEY, panelWidth, savePanelWidth } from "@/lib/panel";
import Icon from "../ui/Icon";
import Db from "./Db";
import Verify from "./Verify";
import s from "./Panel.module.css";

export type PanelTab = "task" | "data" | "tests";

export default function Panel({
  task,
  orgType,
  graded,
  record,
  tab,
  onTab,
  onClose,
  trace,
}: {
  task: TaskDetail;
  orgType: OrgType;
  graded: boolean;
  record: RunRecord | null;
  trace?: string | null;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  onClose: () => void;
}) {
  const [w, setW] = useState(panelWidth);
  useEffect(() => {
    const fit = () => setW(panelWidth());
    window.addEventListener("resize", fit);
    const t = setTimeout(fit, 250);
    return () => {
      window.removeEventListener("resize", fit);
      clearTimeout(t);
    };
  }, []);

  const drag = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => setW(clampPanel(window.innerWidth - ev.clientX));
    const up = (ev: globalThis.PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (ev.type === "pointerup") savePanelWidth(clampPanel(window.innerWidth - ev.clientX));
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  if (!graded) tab = "data";
  const tabBtn = (t: PanelTab, label: string) => (
    <button className={tab === t ? s.tabOn : ""} onClick={() => onTab(t)}>
      {label}
    </button>
  );

  return (
    <aside className={s.panel} style={{ width: w }}>
      <div
        className={s.grip}
        onPointerDown={drag}
        onDoubleClick={() => {
          localStorage.removeItem(PANEL_KEY);
          setW(panelWidth());
        }}
        role="separator"
        tabIndex={0}
        aria-label="Resize inspector"
        aria-valuenow={w}
        aria-valuemin={340}
        aria-valuemax={clampPanel(Infinity)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const next = clampPanel(w + (e.key === "ArrowLeft" ? 32 : -32));
          setW(next);
          savePanelWidth(next);
        }}
        aria-orientation="vertical"
      />
      <div className={s.head}>
        <div className={s.tabs}>
          {graded && tabBtn("task", "Task Metadata")}
          {tabBtn("data", `${orgType.toUpperCase()} Objects`)}
          {graded && tabBtn("tests", "Evaluator")}
        </div>
        {trace && (
          <a className={s.lf} href={trace} target="_blank" rel="noreferrer">
            Langfuse
            <Icon name="arrow" size={11} />
          </a>
        )}
        <button className={s.close} onClick={onClose} aria-label="Close">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className={s.body}>
        {tab === "task" ? (
          <div className={s.task}>
            <p className={s.instruction}>{task.query}</p>
            <dl className={s.meta}>
              <dt>idx</dt>
              <dd>
                <code>{task.idx}</code> ({SPLIT_LABEL[task.split]})
              </dd>
              <dt>task</dt>
              <dd>
                <code>{task.task}</code>
              </dd>
              <dt>skill</dt>
              <dd>{SKILL_LABEL[task.skill]}</dd>
              <dt>agent_type</dt>
              <dd>
                <code>{task.agent_type}</code>
              </dd>
              <dt>reward_metric</dt>
              <dd>
                <code>{METRIC_LABEL[task.reward_metric]}</code>
              </dd>
              <dt>answer (GT)</dt>
              <dd>
                <code>{JSON.stringify(task.answer)}</code>
              </dd>
              {task.persona && (
                <>
                  <dt>persona</dt>
                  <dd>{task.persona}</dd>
                </>
              )}
              {task.metadata.required && (
                <>
                  <dt>metadata.required</dt>
                  <dd style={{ whiteSpace: "pre-wrap" }}>{task.metadata.required.trim()}</dd>
                </>
              )}
              {task.metadata.optional && (
                <>
                  <dt>metadata.optional</dt>
                  <dd style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{task.metadata.optional.trim()}</dd>
                </>
              )}
            </dl>
          </div>
        ) : tab === "data" ? (
          <Db orgType={orgType} />
        ) : record && !record.free ? (
          <Verify record={record} expected={task.answer} />
        ) : (
          <p className={s.quiet}>Run this task to view official Evaluator output.</p>
        )}
      </div>
    </aside>
  );
}
