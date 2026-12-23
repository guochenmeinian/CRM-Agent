"use client";

import { useState } from "react";
import type { Call, RunEvent, RunRecord } from "@/lib/api";
import { tableOf } from "@/lib/sources";
import { fmtMs } from "@/lib/tools";
import Icon from "../ui/Icon";
import styles from "./Steps.module.css";

export type LiveCall = Pick<Call, "seq" | "tool" | "args" | "ok" | "ms" | "result" | "lineage"> & { pending?: boolean };

const TOOL_LABEL: Record<string, string> = {
  query_crm_soql: "Salesforce SOQL Query",
  issue_soql_query: "Salesforce SOQL Query",
  search_crm_sosl: "Salesforce SOSL Search",
  issue_sosl_query: "Salesforce SOSL Search",
  search_knowledge_articles: "Search Knowledge (SOSL)",
  search_products: "Search Products",
  analyze_datasets: "DuckDB Dataset Analysis",
  execute_sql: "SQL Analysis",
  compute: "Calculate",
  chart: "Draw Chart",
  read_result: "Read Rows",
  inspect_result: "Check Fields",
  SOQL: "Salesforce SOQL Query",
  SOSL: "Salesforce SOSL Search",
};

export const prose = (t: string) => {
  const thought = /<thought>([\s\S]*?)(?:<\/thought>|$)/i.exec(t);
  if (thought) return thought[1].trim();
  // While streaming, the closing tag may be missing or cut. The check before the answer stays in the trajectory.
  const answer = /<answer>([\s\S]*)/i.exec(t);
  if (answer) return answer[1].replace(/<\/?[a-z]*>?\s*$/i, "").trim();
  if (/^\s*<(c|ch|che|chec|check|check>[\s\S]*)?$/i.test(t)) return "";
  const resp = /<respond>([\s\S]*?)(?:<\/respond>|$)/i.exec(t);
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
      return patch(e.step, (s) => ({ ...s, text: "" }));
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
        calls: s.calls.map((c) => (c.seq === e.seq ? { ...c, pending: false, ok: e.ok, ms: e.ms, result: e.preview, args: e.args ?? c.args, lineage: e.lineage } : c)),
      }));
    default:
      return steps;
  }
}

const LINES = 6;

function formatArgs(c: LiveCall): string {
  if (typeof c.args.query === "string") return c.args.query;
  // Nested rules stay short here. The Sources panel shows them in full.
  return Object.entries(c.args).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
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
  const table = c.ok ? tableOf(c.result) : null;
  if (table && !open && table.columns.length > 1 && table.rows.length) {
    const columns = table.columns.slice(0, 4);
    return (
      <div className={styles.out}>
        <div className={styles.mini}>
          <table>
            <thead><tr>{columns.map((k) => <th key={k}>{k}</th>)}</tr></thead>
            <tbody>{table.rows.slice(0, 3).map((r, i) => <tr key={i}>{columns.map((k, j) => <td key={k}>{r[j]}</td>)}</tr>)}</tbody>
          </table>
        </div>
        <button onClick={() => setOpen(true)}>{table.total > 3 ? `${table.total.toLocaleString()} rows · ` : ""}Show raw result</button>
      </div>
    );
  }
  const text = (c.result || "(no output)").replace(/\n+$/, "");
  const lines = text.split("\n");
  const long = !!table || lines.length > LINES || text.length > 600;
  const head = lines.slice(0, LINES).join("\n").slice(0, 600);
  return (
    <div className={`${styles.out} ${c.ok ? "" : styles.outBad}`}>
      <pre>{long && !open ? `${head}…` : text}</pre>
      {long && <button onClick={() => setOpen((v) => !v)}>{open ? "Show less" : "Show all"}</button>}
    </div>
  );
}

function Exec({ c, said }: { c: LiveCall; said: string }) {
  const bad = !c.pending && !c.ok;
  const title = TOOL_LABEL[c.tool] ?? c.tool?.replaceAll("_", " ") ?? "Salesforce Query";
  return (
    <li className={styles.step}>
      <span className={`${styles.dot} ${c.pending ? styles.dotLive : bad ? styles.dotBad : ""}`}>
        {c.pending ? <i className={styles.ring} /> : <Icon name={bad ? "alert" : c.tool === "SOSL" || /sosl|search/.test(c.tool) ? "search" : "code"} size={11} />}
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
