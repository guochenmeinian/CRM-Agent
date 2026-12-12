"use client";

import { useEffect, useState } from "react";
import type { Call, Check, RunEvent, RunRecord } from "@/lib/api";
import { fmtMs } from "@/lib/tools";
import Icon from "./Icon";
import styles from "./RunView.module.css";

/* 一次运行：每一步是模型说的话 + 它写的代码 + 执行输出，最后是单元测试。
 * 实时运行时由事件驱动（输出只有前 300 个字符），跑完以后换成保存下来的完整记录。 */

export type LiveCall = Pick<Call, "seq" | "args" | "ok" | "ms" | "result"> & { pending?: boolean; rejected?: boolean; completed?: boolean };
export type CodeStep = { n: number; text: string; calls: LiveCall[]; done: boolean };

/** 保存的记录 → 步骤：transcript 里每条 assistant 消息是一步，代码执行按 turn 归到对应的步 */
export function stepsOf(r: RunRecord): CodeStep[] {
  const said = (r.transcript ?? []).filter(x => x.role === "assistant");
  const n = Math.max(said.length, ...r.calls.map(c => c.turn), 0);
  return Array.from({ length: n }, (_, i) => ({
    n: i + 1, text: said[i]?.text ?? "", done: true,
    calls: r.calls.filter(c => c.turn === i + 1),
  }));
}

/** 实时事件 → 步骤 */
export function applyEvent(steps: CodeStep[], e: RunEvent): CodeStep[] {
  const at = (n: number) => steps.findIndex(s => s.n === n);
  const patch = (n: number, f: (s: CodeStep) => CodeStep) => {
    const i = at(n);
    const base = i >= 0 ? steps[i] : { n, text: "", calls: [], done: false };
    const next = f(base);
    return i >= 0 ? steps.map((s, k) => (k === i ? next : s)) : [...steps, next];
  };
  switch (e.type) {
    case "step_start": return patch(e.step, s => s);
    case "text": return patch(e.step, s => ({ ...s, text: s.text + e.delta }));
    case "step_end": return patch(e.step, s => ({ ...s, done: true }));
    case "tool_start": return patch(e.turn, s => ({ ...s, calls: [...s.calls, { seq: e.seq, args: e.args, ok: true, ms: 0, result: "", pending: true }] }));
    case "tool_end": return patch(e.turn, s => ({ ...s, calls: s.calls.map(c => (c.seq === e.seq
      ? { ...c, pending: false, ok: e.ok, ms: e.ms, result: e.preview, completed: e.completed } : c)) }));
    default: return steps;
  }
}

const LINES = 6;

/** 输出默认只露前几行，点开看全部 */
function Output({ c }: { c: LiveCall }) {
  const [open, setOpen] = useState(false);
  if (c.pending) return <div className={styles.out}><i className={styles.ring} /></div>;
  const text = (c.result || "(no output)").replace(/\n+$/, "");
  const lines = text.split("\n");
  const long = lines.length > LINES || text.length > 600;
  const head = lines.slice(0, LINES).join("\n").slice(0, 600);
  return (
    <div className={`${styles.out} ${c.ok ? "" : styles.outBad}`}>
      <pre>{long && !open ? `${head}…` : text}</pre>
      {long && <button onClick={() => setOpen(v => !v)}>{open ? "收起" : `展开 ${lines.length} 行`}</button>}
    </div>
  );
}

/* 一段代码一个条目：自己的图标、耗时和输出。模型一轮发了几段代码就是几个条目，这一轮说的话放在第一段前面 */
function Exec({ c, said }: { c: LiveCall; said: string }) {
  const bad = !c.pending && !c.ok;
  return (
    <li className={styles.step}>
      <span className={`${styles.dot} ${c.pending ? styles.dotLive : bad ? styles.dotBad : ""}`}>
        {c.pending ? <i className={styles.ring} /> : <Icon name={bad ? "alert" : c.completed ? "check" : "code"} size={11} />}
      </span>
      <div className={styles.body}>
        <div className={styles.codeHead}>
          <b>{c.rejected ? "没执行" : c.completed ? "交卷" : "执行代码"}</b>
          {bad && <span>报错</span>}
          {!c.pending && <small>{fmtMs(c.ms)}</small>}
        </div>
        {said && <p className={styles.said}>{said}</p>}
        <pre className={styles.code}>{typeof c.args.code === "string" ? c.args.code.replace(/\n+$/, "") : JSON.stringify(c.args, null, 1)}</pre>
        <Output c={c} />
      </div>
    </li>
  );
}

function Step({ s, live }: { s: CodeStep; live: boolean }) {
  if (s.calls.length) return <>{s.calls.map((c, i) => <Exec key={c.seq} c={c} said={i === 0 ? s.text : ""} />)}</>;
  const running = live && !s.done;
  if (!s.text && !running) return null;
  return (
    <li className={styles.step}>
      <span className={`${styles.dot} ${running ? styles.dotLive : ""}`}>{running ? <i className={styles.ring} /> : <Icon name="code" size={11} />}</span>
      <div className={styles.body}>{s.text ? <p className={styles.said}>{s.text}</p> : <div className={styles.shimmer}><i /></div>}</div>
    </li>
  );
}

export function Tests({ checks }: { checks: Check[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ul className={styles.tests}>
      {checks.map((c, i) => (
        <li key={i} className={c.passed ? styles.testOk : styles.testBad}>
          <button onClick={() => setOpen(open === i ? null : i)} disabled={!c.detail}>
            <Icon name={c.passed ? "check" : "x"} size={13} />
            <span>{c.name}</span>
          </button>
          {open === i && c.detail && <pre>{c.detail}</pre>}
        </li>
      ))}
    </ul>
  );
}

export default function RunView({ steps, live, checks, answer, error, started }: {
  steps: CodeStep[];
  live: boolean;
  checks: Check[] | null;
  answer?: string;
  error?: string;
  started?: number;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [live]);
  const last = steps[steps.length - 1];
  const waiting = live && (!last || (last.done && !last.calls.some(c => c.pending)));

  return (
    <div className={styles.run}>
      <ol className={styles.steps}>
        {steps.map(s => <Step key={s.n} s={s} live={live} />)}
        {waiting && (
          <li className={styles.step}>
            <span className={`${styles.dot} ${styles.dotLive}`}><i className={styles.ring} /></span>
            <div className={styles.body}><span className={styles.wait}>{steps.length ? "读取输出" : "准备环境"}{started ? ` · ${fmtMs(now - started)}` : ""}</span></div>
          </li>
        )}
      </ol>
      {answer && <p className={styles.answer}>{answer}</p>}
      {error && <div className={styles.err}>{error}</div>}
      {checks && checks.length > 0 && <Tests checks={checks} />}
    </div>
  );
}
