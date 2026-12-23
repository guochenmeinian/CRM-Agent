"use client";

import { useEffect, useState, type RefObject } from "react";
import { motion } from "motion/react";
import ContextUsage from "./ContextUsage";
import type { ContextStep, RunRecord } from "@/lib/api";
import { sourcesOf } from "@/lib/sources";
import { fmtMs, num } from "@/lib/tools";
import Icon from "../ui/Icon";
import Markdown from "../ui/Markdown";
import { useCopy } from "./Chips";
import { prose, stepsOf, type CodeStep } from "./Steps";
import ResultChart from "./ResultChart";
import Trace from "./Trace";
import { useTyped } from "./useTyped";
import s from "./Chat.module.css";

export type Live = {
  contextSteps?: ContextStep[];
  steps: CodeStep[];
  error: string;
  started: number;
  runId: string;
  query: string;
};

/** The score in words. The exact metrics are in the Score tab. */
function verdict(r: RunRecord): { text: string; ok: boolean } {
  const score = Number(r.score ?? 0);
  if (r.reward && typeof r.reward === "object") return { text: `${Math.round(score * 100)}% word overlap with the expected answer`, ok: score > 0 };
  return score >= 1 ? { text: "Correct", ok: true } : { text: "Wrong answer", ok: false };
}

/** A run that ended early has no answer. Show what it was writing. */
function unfinished(r: RunRecord): string {
  if (r.error === "Truncated response" || r.error === "Incomplete response") return "";
  const last = r.traj?.at(-1);
  return last?.role === "assistant" ? prose(last.text) : "";
}

export default function Turn({
  r,
  live,
  last,
  still,
  seen,
  onTests,
  onLog,
  onSources,
  onRetry,
}: {
  r: RunRecord | null;
  live: Live | null;
  last?: boolean;
  /** The turn that was just running: it carries on from the live view. */
  still?: boolean;
  /** How much of the answer has been shown, shared between the live and the finished turn. */
  seen?: RefObject<number>;
  onTests: () => void;
  onLog: () => void;
  /** Open the data behind this answer, at one result if given. */
  onSources?: (id: string | null) => void;
  onRetry?: () => void;
}) {
  const done = !!r;
  const [now, setNow] = useState(Date.now());
  const [copied, copy] = useCopy();

  useEffect(() => {
    if (done) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [done]);

  const all = r ? stepsOf(r) : live?.steps ?? [];
  const tail = !r ? all.at(-1) : undefined;
  const replying = !!tail && !tail.calls.length;
  const steps = replying ? all.slice(0, -1) : all;
  const draft = replying ? prose(tail.text) : "";
  const working = steps.some((st) => st.calls.length);
  const elapsed = r ? r.ms : now - (live?.started ?? now);
  const stopped = r?.error === "Stopped";
  const reply = !r ? "" : !r.answer ? (r.error ? unfinished(r) : "") : r.free ? r.answer : `\`${r.answer}\``;
  const shown = useTyped(done ? reply : draft, !done || !!still, seen);
  const sources = r?.free ? sourcesOf([r.calls]).filter((x) => r.calls.some((c) => c.seq === x.call.seq)) : [];
  const waiting = !done && (!draft && !working);
  const badge = r && !r.free && r.score != null ? verdict(r) : null;

  return (
    <article className={`${s.answer} ${still ? s.calm : ""}`}>
      <div className={s.answerHead}>
        {!done ? (
          waiting && <span className={s.wait}><i className={s.orb} /><span className={s.thinking}>Reading the question…</span></span>
        ) : r.error ? (
          <span className={`${s.badge} ${stopped ? s.badgeQuiet : s.badgeWarn}`}>
            <Icon name={stopped ? "stop" : "alert"} size={12} />
            {stopped ? "Stopped by you" : "The run failed"}
          </span>
        ) : !r.completed && !r.free ? (
          <span className={`${s.badge} ${s.badgeWarn}`}>No answer submitted</span>
        ) : null}
      </div>

      <Trace steps={steps} done={done} live={!!live || !!still} quiet={!!draft || waiting} elapsed={elapsed} />

      <ContextUsage rows={r?.agent_info?.contextSteps ?? live?.contextSteps} />

      {!done && draft && (
        <div className={`${s.answerBody} ${s.writing}`}>
          <Markdown text={shown.text} />
        </div>
      )}

      {done && (
        <div className={live || still ? s.settled : s.reveal}>
          {reply && (
            <div className={s.answerBody}>
              <Markdown text={shown.text} />
            </div>
          )}
          {r.free && r.calls.filter(c => c.tool === "chart" && c.ok).map(c => <ResultChart key={c.seq} call={c} onSource={onSources} />)}
          {sources.length > 0 && onSources && (
            <div className={s.sources}>
              <span>Built from</span>
              {sources.map((x, i) => (
                <motion.button key={x.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(0.4, i * 0.05) }} onClick={() => onSources(x.id)} title={x.title}>
                  <Icon name={x.icon} size={12} />
                  <span>{x.title}</span>
                  {x.info.rows != null && <small>{num(x.info.rows)}</small>}
                </motion.button>
              ))}
            </div>
          )}
          {r.error && !stopped && <div className={s.errBox}>{r.error}</div>}
          {!shown.typing && badge && (
            <div className={s.effects}>
              <button className={`${s.effect} ${badge.ok ? s.effectOk : s.effectBad}`} onClick={onTests}>
                <Icon name={badge.ok ? "check" : "alert"} size={12} />
                {badge.text}
              </button>
            </div>
          )}
          {!shown.typing && <div className={s.actions}>
            <button onClick={() => copy(r.answer || reply)} disabled={!reply}>
              <Icon name={copied ? "check" : "copy"} size={14} />
              {copied ? "Copied" : "Copy"}
            </button>
            {last && r.error && onRetry && (
              <button onClick={onRetry}>
                <Icon name="refresh" size={14} />
                Try again
              </button>
            )}
            <button onClick={onLog}>
              <Icon name="activity" size={14} />
              Full log
            </button>
            <small className={s.elapsed}>
              {[
                fmtMs(r.ms),
                `${r.steps} ${r.steps === 1 ? "step" : "steps"}`,
                r.tokens?.prompt ? `${num(r.tokens.prompt + r.tokens.output)} tokens` : "",
                r.cost ? `$${r.cost.toFixed(4)}` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </div>}
        </div>
      )}
    </article>
  );
}
