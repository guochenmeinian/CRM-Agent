"use client";

import { useLayoutEffect, useState, type PointerEvent, type ReactNode } from "react";
import { motion } from "motion/react";
import { clampPanel, PANEL_KEY, panelWidth, savePanelWidth } from "@/lib/panel";
import Icon from "../ui/Icon";
import s from "./Panel.module.css";

export type Tab<T extends string> = { id: T; label: string; body: ReactNode };

/** The resizable inspector on the right. The page decides which tabs it has. */
export default function Panel<T extends string>({ tabs, tab, onTab, onClose, trace, head }: {
  tabs: Tab<T>[];
  tab: T;
  onTab: (t: T) => void;
  onClose: () => void;
  trace?: string | null;
  /** Shown in place of the tabs. */
  head?: ReactNode;
}) {
  // The server does not know the window, so the first render uses fixed sizes.
  const [w, setW] = useState(440);
  const [max, setMax] = useState(720);
  useLayoutEffect(() => {
    const fit = () => {
      setW(panelWidth());
      setMax(clampPanel(Infinity));
    };
    fit();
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

  const shown = tabs.find((t) => t.id === tab) ?? tabs[0];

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
        aria-label="调整面板宽度"
        aria-valuenow={w}
        aria-valuemin={340}
        aria-valuemax={max}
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
        {head ?? <div className={s.tabs}>
          {tabs.map((t) => (
            <button key={t.id} className={t.id === shown.id ? s.tabOn : ""} aria-pressed={t.id === shown.id} onClick={() => onTab(t.id)}>
              {t.id === shown.id && <motion.i layoutId="panel-tab" className={s.tabPill} />}
              <span>{t.label}</span>
            </button>
          ))}
        </div>}
        {trace && (
          <a className={s.lf} href={trace} target="_blank" rel="noreferrer">
            Langfuse
            <Icon name="arrow" size={11} />
          </a>
        )}
        <button className={s.close} onClick={onClose} aria-label="关闭">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className={s.body} key={shown.id}>{shown.body}</div>
    </aside>
  );
}
