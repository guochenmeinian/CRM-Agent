"use client";

import { useState } from "react";
import type { Call, RunEvent, RunRecord } from "@/lib/api";
import { fmtMs } from "@/lib/tools";
import Icon from "../ui/Icon";
import styles from "./Steps.module.css";

export type LiveCall = Pick<Call, "seq" | "tool" | "args" | "ok" | "ms" | "result"> & { pending?: boolean };

const TOOL_LABEL: Record<string, string> = {
  describe_objects: "Inspect schema",
  compute: "Compute",
  load_skill: "Load skill",
  read_result: "Read result",
  SOQL: "Salesforce SOQL Query",
  SOSL: "Salesforce SOSL Search",
  salesforce: "Salesforce Query",
};

export const prose = (t: string) => {
  const thought = /<thought>([\s\S]*?)<\/thought>/i.exec(t);
  if (thought) return thought[1].trim();
  const resp = /<respond>([\s\S]*?)<\/respond>/i.exec(t);
  if (resp) return resp[1].trim();
  return t
    .replace(/<tool>[\s\S]*?(<\/tool>|$)/gi, "")
    .replace(/<execute>[\s\S]*?(<\/execute>|$)/gi, "")
    .replace(/<respond>[\s\S]*?(<\/respond>|$)/gi, "")
    .trim();
};

export type CodeStep = { n: number; text: string; calls: LiveCall[]; done: boolean };

export function stepsOf(r: RunRecord): CodeStep[] {
  const said = (r.traj ?? []).filter((x) => x.role === "assistant");
  const n = Math.max(said.length, ...r.calls.map((c) => c.turn), 0);
  return Array.from({ length: n }, (_, i) => ({
    n: i + 1,
    text: said[i]?.text ?? "",
    done: true,
    calls: r.calls.filter((c) => c.turn === i + 1),
  })).filter((st) => st.calls.length);
}

export function applyEvent(steps: CodeStep[], e: RunEvent): CodeStep[] {
  const at = (n: number) => steps.findIndex((s) => s.n === n);
  const patch = (n: number, f: (s: CodeStep) => CodeStep) => {
    const i = at(n);
    const base = i >= 0 ? steps[i] : { n, text: "", calls: [], done: false };
    const next = f(base);
    return i >= 0 ? steps.map((s, k) => (k === i ? next : s)) : [...steps, next];
  };
  switch (e.type) {
    case "step_start":
      return patch(e.step, (s) => s);
    case "text":
      return patch(e.step, (s) => ({ ...s, text: s.text + e.delta }));
    case "step_end":
      return patch(e.step, (s) => ({ ...s, done: true }));
    case "tool_start":
      return patch(e.turn, (s) => ({
        ...s,
        calls: [...s.calls, { seq: e.seq, tool: e.tool, args: e.args, ok: true, ms: 0, result: "", pending: true }],
      }));
    case "tool_end":
      return patch(e.turn, (s) => ({
        ...s,
        calls: s.calls.map((c) => (c.seq === e.seq ? { ...c, pending: false, ok: e.ok, ms: e.ms, result: e.preview } : c)),
      }));
    default:
      return steps;
  }
}

const LINES = 6;

function formatArgs(c: LiveCall): string {
  if (typeof c.args.query === "string") return c.args.query;
  const keys = Object.keys(c.args);
  return keys.length ? JSON.stringify(c.args, null, 2) : "";
}

function Output({ c }: { c: LiveCall }) {
  const [open, setOpen] = useState(false);
  if (c.pending) {
    return (
      <div className={styles.out}>
        <i className={styles.ring} />
      </div>
    );
  }
  const text = (c.result || "(no output)").replace(/\n+$/, "");
  const lines = text.split("\n");
  const long = lines.length > LINES || text.length > 600;
  const head = lines.slice(0, LINES).join("\n").slice(0, 600);
  return (
    <div className={`${styles.out} ${c.ok ? "" : styles.outBad}`}>
      <pre>{long && !open ? `${head}…` : text}</pre>
      {long && <button onClick={() => setOpen((v) => !v)}>{open ? "收起" : `展开 ${lines.length} 行`}</button>}
    </div>
  );
}

function Exec({ c, said }: { c: LiveCall; said: string }) {
  const bad = !c.pending && !c.ok;
  const title = TOOL_LABEL[c.tool] ?? c.tool ?? "Salesforce Query";
  return (
    <li className={styles.step}>
      <span className={`${styles.dot} ${c.pending ? styles.dotLive : bad ? styles.dotBad : ""}`}>
        {c.pending ? <i className={styles.ring} /> : <Icon name={bad ? "alert" : c.tool === "SOSL" ? "search" : "code"} size={11} />}
      </span>
      <div className={styles.body}>
        <div className={styles.codeHead}>
          <b>{title}</b>
          {bad && <span>Tool Error</span>}
          {!c.pending && <small>{fmtMs(c.ms)}</small>}
        </div>
        {said && <p className={styles.said}>{said}</p>}
        <pre className={styles.code}>{formatArgs(c)}</pre>
        <Output c={c} />
      </div>
    </li>
  );
}

function Step({ s, live }: { s: CodeStep; live: boolean }) {
  const said = prose(s.text);
  if (s.calls.length) {
    return (
      <>
        {s.calls.map((c, i) => (
          <Exec key={c.seq} c={c} said={i === 0 ? said : ""} />
        ))}
      </>
    );
  }
  const running = live && !s.done;
  if (!said && !running) return null;
  return (
    <li className={styles.step}>
      <span className={`${styles.dot} ${running ? styles.dotLive : ""}`}>{running ? <i className={styles.ring} /> : <Icon name="code" size={11} />}</span>
      <div className={styles.body}>{said ? <p className={styles.said}>{said}</p> : <div className={styles.shimmer}><i /></div>}</div>
    </li>
  );
}

export default function Steps({ steps, live }: { steps: CodeStep[]; live: boolean }) {
  const last = steps[steps.length - 1];
  const waiting = live && (!last || (last.done && !last.calls.some((c) => c.pending)));
  return (
    <ol className={styles.steps}>
      {steps.map((st) => (
        <Step key={st.n} s={st} live={live} />
      ))}
      {waiting && (
        <li className={styles.step}>
          <span className={`${styles.dot} ${styles.dotLive}`}>
            <i className={styles.ring} />
          </span>
          <div className={styles.body}>
            <span className={styles.wait}>{steps.length ? "Evaluating response…" : "Connecting to Salesforce Org…"}</span>
          </div>
        </li>
      )}
    </ol>
  );
}
