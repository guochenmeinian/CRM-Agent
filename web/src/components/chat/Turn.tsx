"use client";

import { useEffect, useState } from "react";
import type { Check, RunRecord } from "@/lib/api";
import { fmtMs, num } from "@/lib/tools";
import Icon from "../ui/Icon";
import Markdown from "../ui/Markdown";
import Mascot from "../ui/Mascot";
import { useCopy } from "./Chips";
import { stepsOf, type CodeStep } from "./Steps";
import Trace from "./Trace";
import s from "./Chat.module.css";

/** 正在跑的一次运行：事件流累积出来的状态 */
export type Live = { steps: CodeStep[]; checks: Check[] | null; error: string; started: number; stage: string; runId: string; instruction: string; free: boolean };

/* 一轮回答：执行过程、答案、结论标签，以及复制和用量；完整上下文只放在最后一轮（整段对话共用一份） */
export default function Turn({ r, live, last, onTests, onLog }: { r: RunRecord | null; live: Live | null; last?: boolean; onTests: () => void; onLog: () => void }) {
  const done = !!r;
  const [now, setNow] = useState(Date.now());
  const [copied, copy] = useCopy();
  useEffect(() => {
    if (done) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [done]);
  const steps = r ? stepsOf(r) : live?.steps ?? [];
  const elapsed = r ? r.ms : now - (live?.started ?? now);
  const mood = !done ? "think" : r.error ? "sorry" : "happy";
  const thinking = live?.stage === "evaluate" ? "跑单元测试" : live?.stage === "acquire" ? "等空闲环境" : "正在处理";

  return (
    <article className={`${s.answer} ${r?.error ? s.answerError : ""}`}>
      <div className={s.answerHead}>
        <span className={s.answerMark}><Mascot size={34} mood={mood} /></span>
        {!done ? <span className={s.thinking}>{thinking}</span>
          : r.error ? <span className={`${s.badge} ${s.badgeWarn}`}><Icon name="alert" size={12} />运行出错</span>
          : !r.completed && !r.free ? <span className={`${s.badge} ${s.badgeWarn}`}>没交卷</span>
          : null}
      </div>

      <Trace steps={steps} done={done} live={!!live} elapsed={elapsed} />

      {done && (
        <div className={live ? "" : s.reveal}>
          {r.answer && <div className={s.answerBody}><Markdown text={r.answer} /></div>}
          {r.error && <div className={s.errBox}>{r.error}</div>}
          {r.checks_total > 0 && (
            <div className={s.effects}>
              <button className={`${s.effect} ${r.passed ? s.effectOk : s.effectBad}`} onClick={onTests}>
                <Icon name={r.passed ? "check" : "alert"} size={12} />{r.passed ? "结果正确" : "结果不对"}
              </button>
            </div>
          )}
          <div className={s.actions}>
            <button onClick={() => copy(r.answer)} disabled={!r.answer}><Icon name={copied ? "check" : "copy"} size={14} />{copied ? "已复制" : "复制"}</button>
            {last && <button onClick={onLog}><Icon name="layers" size={14} />完整上下文</button>}
            <small className={s.elapsed}>
              {[fmtMs(r.ms), `${r.steps} 步`, r.tokens ? `${num(r.tokens.prompt + r.tokens.output)} tokens` : "", r.cost != null ? `$${r.cost.toFixed(4)}` : ""]
                .filter(Boolean).join(" · ")}
            </small>
          </div>
        </div>
      )}
    </article>
  );
}
