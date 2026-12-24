"use client";

import { useEffect, useRef, useState } from "react";
import { fmtMs } from "@/lib/tools";
import Icon from "../ui/Icon";
import Steps, { type CodeStep } from "./Steps";
import s from "./Trace.module.css";

export default function Trace({
  steps,
  done,
  live,
  quiet,
  elapsed,
}: {
  steps: CodeStep[];
  done: boolean;
  live: boolean;
  quiet?: boolean;
  elapsed: number;
}) {
  const [open, setOpen] = useState(live);
  const was = useRef(done && !live); // a turn that just finished starts open, then folds
  useEffect(() => {
    if (done && !was.current) {
      const t = setTimeout(() => {
        was.current = true;
        setOpen(false);
      }, 900);
      return () => clearTimeout(t);
    }
  }, [done]);
  const calls = steps.flatMap((st) => st.calls);
  const cur = steps[steps.length - 1];
  if (!calls.length) return null;
  const label = done
    ? `查了 ${calls.length} 次数据，看看每一步做了什么`
    : !cur
      ? "连接 Salesforce…"
      : cur.calls.some((c) => c.pending)
        ? "正在执行…"
        : !cur.done
          ? "正在想下一步…"
          : "正在读取结果…";
  return (
    <section className={`${s.trace} ${open ? s.open : ""}`}>
      <button className={s.bar} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {done ? <Icon name="code" size={13} /> : <i className={s.orb} />}
        <span className={done ? "" : s.busy}>{label}</span>
        <small>{fmtMs(elapsed)}</small>
        <Icon name="arrow" size={12} className={s.chev} />
      </button>
      <div className={s.collapse}>
        <div>
          <Steps steps={steps} live={live && !done && !quiet} />
        </div>
      </div>
    </section>
  );
}
