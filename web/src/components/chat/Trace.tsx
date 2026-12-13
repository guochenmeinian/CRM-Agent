"use client";

import { useEffect, useRef, useState } from "react";
import { fmtMs } from "@/lib/tools";
import Icon from "../ui/Icon";
import Steps, { dispatches, type CodeStep } from "./Steps";
import s from "./Trace.module.css";

/* 执行过程：收起时是一行摘要，展开是每段代码和输出。跑的时候展开，跑完一会儿自动收起；没执行代码就不显示 */

export default function Trace({ steps, done, live, quiet, elapsed }: { steps: CodeStep[]; done: boolean; live: boolean; quiet?: boolean; elapsed: number }) {
  const [open, setOpen] = useState(live);
  const was = useRef(done);
  useEffect(() => {
    if (done && !was.current) { was.current = true; const t = setTimeout(() => setOpen(false), 900); return () => clearTimeout(t); }
  }, [done]);
  const calls = steps.flatMap(st => st.calls);
  const cur = steps[steps.length - 1];
  if (!calls.length && !steps.some(st => dispatches(st.text))) return null;   // 没执行代码、没派任务（直接回话）就不显示过程
  const label = done
    ? `执行了 ${calls.length} 段代码`
    : !cur ? "准备环境" : cur.calls.some(c => c.pending) ? "执行代码中" : !cur.done ? "思考中" : "读取输出";
  return (
    <section className={`${s.trace} ${open ? s.open : ""}`}>
      <button className={s.bar} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <Icon name="code" size={13} />
        <span>{label}</span>
        <small>{fmtMs(elapsed)}</small>
        <Icon name="arrow" size={12} className={s.chev} />
      </button>
      <div className={s.collapse}>
        <div><Steps steps={steps} live={live && !done && !quiet} /></div>
      </div>
    </section>
  );
}
