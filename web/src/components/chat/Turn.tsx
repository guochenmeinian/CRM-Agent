"use client";

import { useEffect, useState } from "react";
import type { Check, RunRecord } from "@/lib/api";
import { fmtMs, num } from "@/lib/tools";
import Icon from "../ui/Icon";
import Markdown from "../ui/Markdown";
import Mascot from "../ui/Mascot";
import { useCopy } from "./Chips";
import { dispatches, prose, stepsOf, type CodeStep } from "./Steps";
import Trace from "./Trace";
import s from "./Chat.module.css";

/** 正在跑的一次运行：事件流累积出来的状态 */
export type Live = { steps: CodeStep[]; checks: Check[] | null; error: string; started: number; stage: string; runId: string; instruction: string; free: boolean; agent: string };

/* 一轮回答：执行过程、答案、结论标签，以及复制和用量；完整上下文只放在最后一轮（整段对话共用一份）。
 * 跑的时候：最后一步还没出现代码或任务，就当它是给用户的回复，直接逐字写在答案的位置；
 * 出了代码就归进执行过程。同一时间只有一处在转：还没出字时是头像旁的"思考中"，之后是执行过程里正在跑的那一步 */
export default function Turn({ r, live, last, still, onTests, onLog }: {
  r: RunRecord | null; live: Live | null; last?: boolean; still?: boolean; onTests: () => void; onLog: () => void;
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
  const replying = !!tail && !tail.calls.length && !dispatches(tail.text) && !/```/.test(tail.text);
  const steps = replying ? all.slice(0, -1) : all;
  const draft = replying ? prose(tail.text) : "";
  const working = steps.some(st => st.calls.length || dispatches(st.text));
  const elapsed = r ? r.ms : now - (live?.started ?? now);
  // 判分的运行：答案栏是交卷的值（在右侧结果里），这里给用户看的是 <message>
  const reply = r ? (r.free ? r.answer : r.message || r.answer) : "";
  const mood = !done ? "think" : r.error ? "sorry" : "happy";
  const thinking = live?.stage === "evaluate" ? "跑单元测试" : live?.stage === "acquire" ? "等空闲环境" : "思考中";
  const waiting = !done && (live?.stage === "evaluate" || (!draft && !working));

  return (
    <article className={`${s.answer} ${r?.error ? s.answerError : ""}`}>
      <div className={s.answerHead}>
        <span className={s.answerMark}><Mascot size={34} mood={mood} /></span>
        {!done ? waiting && <span className={s.thinking}>{thinking}</span>
          : r.error ? <span className={`${s.badge} ${s.badgeWarn}`}><Icon name="alert" size={12} />运行出错</span>
          : !r.completed && !r.free ? <span className={`${s.badge} ${s.badgeWarn}`}>没交卷</span>
          : null}
      </div>

      <Trace steps={steps} done={done} live={!!live} quiet={!!draft || waiting} elapsed={elapsed} />

      {!done && draft && <div className={s.answerBody}><Markdown text={draft} /></div>}

      {done && (
        <div className={live || still ? s.settled : s.reveal}>
          {reply && <div className={s.answerBody}><Markdown text={reply} /></div>}
          {r.error && <div className={s.errBox}>{r.error}</div>}
          {r.checks_total > 0 && (
            <div className={s.effects}>
              <button className={`${s.effect} ${r.passed ? s.effectOk : s.effectBad}`} onClick={onTests}>
                <Icon name={r.passed ? "check" : "alert"} size={12} />{r.passed ? "结果正确" : "结果不对"}
              </button>
            </div>
          )}
          <div className={s.actions}>
            <button onClick={() => copy(reply)} disabled={!reply}><Icon name={copied ? "check" : "copy"} size={14} />{copied ? "已复制" : "复制"}</button>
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
