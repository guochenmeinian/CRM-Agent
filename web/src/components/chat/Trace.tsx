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
  const was = useRef(done);
  useEffect(() => {
    if (done && !was.current) {
      was.current = true;
      const t = setTimeout(() => setOpen(false), 900);
      return () => clearTimeout(t);
    }
  }, [done]);
  const calls = steps.flatMap((st) => st.calls);
  const cur = steps[steps.length - 1];
  if (!calls.length) return null;
  const label = done
    ? `Executed ${calls.length} SOQL / SOSL ${calls.length === 1 ? "query" : "queries"}`
    : !cur
      ? "Connecting to Salesforce…"
      : cur.calls.some((c) => c.pending)
        ? "Executing SOQL / SOSL query…"
        : !cur.done
          ? "Reasoning (<thought>)…"
          : "Reading observation…";
  return (
    <section className={`${s.trace} ${open ? s.open : ""}`}>
      <button className={s.bar} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Icon name="code" size={13} />
        <span>{label}</span>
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
