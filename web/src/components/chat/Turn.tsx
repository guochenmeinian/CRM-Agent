"use client";

import { useEffect, useState } from "react";
import { type FuzzyReward, type RunRecord } from "@/lib/api";
import { fmtMs, num } from "@/lib/tools";
import Icon from "../ui/Icon";
import Markdown from "../ui/Markdown";
import { useCopy } from "./Chips";
import { prose, stepsOf, type CodeStep } from "./Steps";
import Trace from "./Trace";
import s from "./Chat.module.css";

export type Live = {
  steps: CodeStep[];
  reward: number | FuzzyReward | null;
  score: number | null;
  error: string;
  started: number;
  stage: string;
  runId: string;
  query: string;
  free: boolean;
};

function formatRewardBadge(r: RunRecord): { text: string; ok: boolean } {
  if (r.reward && typeof r.reward === "object") {
    return {
      text: `F1 ${r.reward.f1.toFixed(3)} · BLEU ${r.reward.bleu.toFixed(3)} · ROUGE-L ${r.reward.rouge["rouge-l"].toFixed(3)}`,
      ok: r.reward.f1 > 0,
    };
  }
  const sc = Number(r.score ?? 0);
  return {
    text: `${r.reward_metric}: reward = ${sc}`,
    ok: sc >= 1,
  };
}

export default function Turn({
  r,
  live,
  last,
  still,
  onTests,
  onLog,
}: {
  r: RunRecord | null;
  live: Live | null;
  last?: boolean;
  still?: boolean;
  onTests: () => void;
  onLog: () => void;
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
  const reply = r ? (r.free ? r.answer : r.answer ? `\`${r.answer}\`` : "") : "";
  const waiting = !done && (!draft && !working);
  const badge = r && !r.free && r.score != null ? formatRewardBadge(r) : null;

  return (
    <article className={`${s.answer} ${r?.error ? s.answerError : ""}`}>
      <div className={s.answerHead}>
        {!done ? (
          waiting && <span className={s.thinking}>Running CRM Agent…</span>
        ) : r.error ? (
          <span className={`${s.badge} ${s.badgeWarn}`}>
            <Icon name="alert" size={12} />
            {r.error}
          </span>
        ) : !r.completed && !r.free ? (
          <span className={`${s.badge} ${s.badgeWarn}`}>No &lt;respond&gt; submitted</span>
        ) : null}
      </div>

      <Trace steps={steps} done={done} live={!!live} quiet={!!draft || waiting} elapsed={elapsed} />

      {!done && draft && (
        <div className={s.answerBody}>
          <Markdown text={draft} />
        </div>
      )}

      {done && (
        <div className={live || still ? s.settled : s.reveal}>
          {reply && (
            <div className={s.answerBody}>
              <Markdown text={reply} />
            </div>
          )}
          {r.error && <div className={s.errBox}>{r.error}</div>}
          {badge && (
            <div className={s.effects}>
              <button className={`${s.effect} ${badge.ok ? s.effectOk : s.effectBad}`} onClick={onTests}>
                <Icon name={badge.ok ? "check" : "alert"} size={12} />
                {badge.text}
              </button>
            </div>
          )}
          <div className={s.actions}>
            <button onClick={() => copy(r.answer || "")} disabled={!r.answer}>
              <Icon name={copied ? "check" : "copy"} size={14} />
              {copied ? "Copied" : "Copy"}
            </button>
            {last && (
              <button onClick={onLog}>
                <Icon name="layers" size={14} />
                Trajectory
              </button>
            )}
            <small className={s.elapsed}>
              {[
                fmtMs(r.ms),
                `${r.steps} turns`,
                `${r.tool_calls} tool calls`,
                r.tokens ? `${num(r.tokens.prompt + r.tokens.output)} tokens` : "",
                r.cost != null ? `$${r.cost.toFixed(4)}` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </div>
        </div>
      )}
    </article>
  );
}
