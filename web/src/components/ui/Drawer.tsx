"use client";

import { useEffect, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import Icon from "./Icon";
import s from "./Drawer.module.css";

/* 右侧抽屉。点遮罩或 Esc 关闭 */
export default function Drawer({ title, sub, head, onClose, children }: {
  title: ReactNode; sub?: ReactNode; head?: ReactNode; onClose: () => void; children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <motion.div className={s.backdrop} onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.section className={s.drawer} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}
        initial={{ x: 120 }} animate={{ x: 0 }} exit={{ x: 160 }}>
        <header className={s.head}>
          {head}
          <div className={s.headText}>
            <h2>{title}</h2>
            {sub && <small>{sub}</small>}
          </div>
          <button className={s.close} aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button>
        </header>
        <div className={s.body}>{children}</div>
      </motion.section>
    </motion.div>
  );
}

export function Fold({ title, hint, children, open: initial = false }: {
  title: ReactNode; hint?: ReactNode; children: ReactNode; open?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <div className={`${s.fold} ${open ? s.foldOpen : ""}`}>
      <button className={s.foldHead} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <Icon name="arrow" size={12} className={s.chev} />
        <b>{title}</b>
        {hint && <small>{hint}</small>}
      </button>
      {open && <div className={s.foldBody}>{children}</div>}
    </div>
  );
}

export function Pre({ text, max = 1600 }: { text: string; max?: number }) {
  const [all, setAll] = useState(false);
  const long = text.length > max;
  return (
    <>
      <pre className={s.pre}>{all || !long ? text : text.slice(0, max) + "\n…"}</pre>
      {long && <button className={s.more} onClick={() => setAll(v => !v)}>{all ? "Show less" : `Show all (${text.length.toLocaleString()} chars)`}</button>}
    </>
  );
}
