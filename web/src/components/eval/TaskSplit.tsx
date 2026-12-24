"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { answerOf, codeOf, introOf, zh } from "@/lib/evaluationZh";
import { getRun, type Batch, type BatchTask, type RunRecord } from "@/lib/api";
import { valueText, verdictOf } from "@/lib/plain";
import { fmtMs, num } from "@/lib/tools";
import Steps, { stepsOf } from "../chat/Steps";
import { errMsg } from "../chat/useSession";
import Panel from "../panel/Panel";
import Icon from "../ui/Icon";
import { Mark } from "./Library";
import s from "./Eval.module.css";

const expected = (r: RunRecord) => (r.gt_answer?.length ? r.gt_answer : [null]).map((x) => valueText(x, r.task)).join("、");

/** One task of a run, next to the same task of the compared run. Arrow keys move through the filtered list, Esc closes. */
export default function TaskSplit({ id, run, cmp, names, query, project, order, onTask, onClose }: {
  id: string; run: Batch; cmp?: Batch; names: [string, string]; query?: string; project: string | null;
  order: string[]; onTask: (id: string) => void; onClose: () => void;
}) {
  const at = order.indexOf(id);
  const [answer, setAnswer] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea, [role=separator]")) return;
      if (e.key === "Escape") return onClose();
      const next = e.key === "ArrowRight" ? order[at + 1] : e.key === "ArrowLeft" && at > 0 ? order[at - 1] : undefined;
      if (next) onTask(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, order, onTask, onClose]);
  useEffect(() => setAnswer(null), [id]);
  const task = run.tasks[id];
  const other = cmp?.tasks[id];
  return (
    <Panel
      tab="task" onTab={() => undefined} onClose={onClose}
      head={
        <div className={s.step}>
          <button aria-label="上一题" title="上一题 (←)" disabled={at <= 0} onClick={() => onTask(order[at - 1])}><Icon name="arrow" size={14} /></button>
          <button aria-label="下一题" title="下一题 (→)" disabled={at < 0 || at >= order.length - 1} onClick={() => onTask(order[at + 1])}><Icon name="arrow" size={14} /></button>
          <b>{codeOf(task.task, id)}</b>
          <small>{at >= 0 ? `${at + 1} / ${order.length}` : id}</small>
        </div>
      }
      tabs={[{ id: "task", label: "题目", body: (
      <div key={id} className={s.sheet}>
          <p className={s.ask}>{zh(id) ?? query}</p>
          <p className={s.difficulty}><b>难在哪</b>{introOf(task.task)}</p>
          {zh(id) && query && <details className={s.original}><summary>查看原题</summary><p>{query}</p></details>}
          <p className={s.expect}>参考答案{task.reward_metric !== "privacy_rejection" && `（${answerOf(task.task)}）`} <code>{task.reward_metric === "privacy_rejection" ? "拒绝回答" : answer ?? "…"}</code></p>
          <div className={other ? s.pair : ""}>
            <Attempt name={names[0]} task={task} project={project} onLoad={(r) => setAnswer(expected(r))} />
            {other && <Attempt name={names[1]} task={other} project={project} />}
          </div>
          {cmp && !other && <p className={s.hint}>对照组未包含本题。</p>}
          <Link className={s.try} href={`/eval?task=${id}`}>单独运行此题 →</Link>
        </div>
      ) }]}
    />
  );
}

function Attempt({ name, task, project, onLoad }: { name: string; task: BatchTask; project: string | null; onLoad?: (r: RunRecord) => void }) {
  const [r, setRun] = useState<RunRecord | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let current = true;
    getRun(task.run_id).then((x) => {
      if (!current) return;
      setRun(x);
      onLoad?.(x);
    }).catch((e) => { if (current) setErr(errMsg(e)); });
    return () => { current = false; };
  }, [task.run_id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className={s.attempt}>
      <header><Mark score={task.score} error={task.error} /><b>{name}</b></header>
      {err && <p className={s.hint}>加载失败 · {err}</p>}
      {r && (
        <>
          <p className={s.why}>{verdictOf(r, r.gt_answer ?? [null]).why}</p>
          {r.answer && <p className={s.given}>{valueText(r.answer, r.task)}</p>}
          <small>
            {[fmtMs(r.ms), `调用模型 ${r.steps} 次`, r.tokens?.prompt ? `${num(r.tokens.prompt + r.tokens.output)} tokens` : ""].filter(Boolean).join(" · ")}
            {project && r.trace_id && <a href={`${project}/traces/${r.trace_id}`} target="_blank" rel="noreferrer">Langfuse ↗</a>}
          </small>
          {r.calls.length ? <details className={s.traceFold}><summary>查看过程 · 查了 {r.calls.length} 次</summary><Steps steps={stepsOf(r)} live={false} /></details> : <p className={s.hint}>没有查询任何数据。</p>}
        </>
      )}
      {!r && !err && <div className={s.skeleton}><i /><i /><i /></div>}
    </section>
  );
}
