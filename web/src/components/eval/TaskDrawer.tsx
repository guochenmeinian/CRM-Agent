"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getRun, type Batch, type BatchTask, type RunRecord } from "@/lib/api";
import { fmtMs, num } from "@/lib/tools";
import Steps, { stepsOf } from "../chat/Steps";
import { errMsg } from "../chat/useSession";
import Drawer from "../ui/Drawer";
import Icon from "../ui/Icon";
import { Mark } from "./Library";
import s from "./Eval.module.css";

const expected = (r: RunRecord) => r.gt_answer?.map((x) => x ?? "None").join(", ") || "None";

/** One task of a run, next to the same task of the compared run. Arrow keys move through the filtered list. */
export default function TaskDrawer({ id, run, cmp, names, query, project, order, onTask, onClose }: {
  id: string; run: Batch; cmp?: Batch; names: [string, string]; query?: string; project: string | null;
  order: string[]; onTask: (id: string) => void; onClose: () => void;
}) {
  const at = order.indexOf(id);
  const [answer, setAnswer] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const next = e.key === "ArrowRight" ? order[at + 1] : e.key === "ArrowLeft" && at > 0 ? order[at - 1] : undefined;
      if (next) onTask(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, order, onTask]);
  useEffect(() => setAnswer(null), [id]);
  const task = run.tasks[id];
  const other = cmp?.tasks[id];
  return (
    <Drawer
      onClose={onClose} title={task.task.replaceAll("_", " ")}
      sub={<>{id}{at >= 0 && ` · ${at + 1} of ${order.length}`}</>}
      head={
        <div className={s.step}>
          <button aria-label="Previous task" title="Previous (←)" disabled={at <= 0} onClick={() => onTask(order[at - 1])}><Icon name="arrow" size={14} /></button>
          <button aria-label="Next task" title="Next (→)" disabled={at < 0 || at >= order.length - 1} onClick={() => onTask(order[at + 1])}><Icon name="arrow" size={14} /></button>
        </div>
      }
    >
      <div key={id} className={s.sheet}>
        <p className={s.ask}>{query}</p>
        <p className={s.expect}>Expected answer <code>{answer ?? "…"}</code></p>
        <div className={other ? s.pair : ""}>
          <Attempt name={names[0]} task={task} project={project} onLoad={(r) => setAnswer(expected(r))} />
          {other && <Attempt name={names[1]} task={other} project={project} />}
        </div>
        {cmp && !other && <p className={s.hint}>The compared run did not include this task.</p>}
        <Link className={s.try} href={`/eval?task=${id}`}>Try this task yourself →</Link>
      </div>
    </Drawer>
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
      {err && <p className={s.hint}>Could not load this run: {err}</p>}
      {r && (
        <>
          <p className={s.given}>{r.answer || r.error || "No answer"}</p>
          <small>
            {[fmtMs(r.ms), `${r.steps} ${r.steps === 1 ? "step" : "steps"}`, r.tokens?.prompt ? `${num(r.tokens.prompt + r.tokens.output)} tokens` : ""].filter(Boolean).join(" · ")}
            {project && r.trace_id && <a href={`${project}/traces/${r.trace_id}`} target="_blank" rel="noreferrer">Langfuse ↗</a>}
          </small>
          {r.calls.length ? <Steps steps={stepsOf(r)} live={false} /> : <p className={s.hint}>The agent answered without reading any data.</p>}
        </>
      )}
      {!r && !err && <div className={s.skeleton}><i /><i /><i /></div>}
    </section>
  );
}
