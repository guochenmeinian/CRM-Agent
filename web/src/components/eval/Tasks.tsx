"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { getObs, getTask, startBatch, type TaskDetail } from "@/lib/api";
import { codeOf, zh, introOf } from "@/lib/evaluationZh";
import { SKILL_LABEL } from "@/lib/api";
import { TaskId } from "../chat/Chips";
import Thread from "../chat/Thread";
import { errMsg, useSession } from "../chat/useSession";
import Db from "../panel/Db";
import Panel from "../panel/Panel";
import TaskMeta from "../panel/TaskMeta";
import Verify from "../panel/Verify";
import Icon from "../ui/Icon";
import EvalSidebar, { EvalTabs, useBatches } from "./EvalSidebar";
import Library, { type Selection } from "./Library";
import RunBar, { useSetup } from "./RunBar";
import sh from "../ui/Shell.module.css";
import cs from "../chat/Chat.module.css";
import s from "./Eval.module.css";

/** Choose tasks, then run the whole set or open one task and run it here. */
export default function Tasks() {
  const params = useSearchParams();
  const router = useRouter();
  const runParam = params.get("run") ?? "";
  const [sideOpen, setSideOpen] = useState(true);
  const [panelOpen, setPanelOpen] = useState(true);
  const [tab, setTab] = useState<"task" | "score" | "data">("task");
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [picked, pick] = useState<Selection | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const list = useRef<HTMLElement>(null);
  const setup = useSetup();
  const session = useSession(runParam, useCallback((id: string) => router.push(`/eval?run=${id}`), [router]), params.get('task') ?? '');
  const { turns, live, err, setErr } = session;
  const { data, load } = useBatches((e) => setErr(errMsg(e)));
  const record = turns.at(-1) ?? null;
  const taskId = params.get("task") || record?.task_id || (live ? task?.id : "") || "";
  const single = !!taskId || !!runParam;

  useEffect(() => {
    if (window.innerWidth <= 900) setSideOpen(false);
    if (window.innerWidth <= 1000) setPanelOpen(false);
    getObs().then((o) => setProject(o.project)).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!taskId) return setTask(null);
    let current = true;
    getTask(taskId).then((t) => { if (current) setTask(t); }).catch((e) => { if (current) setErr(errMsg(e)); });
    return () => { current = false; };
  }, [taskId, setErr]);
  useEffect(() => setTab(record ? "score" : "task"), [record?.run_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = { harness: setup.harness, evalMode: setup.evalMode, privacyAwarePrompt: setup.privacy };
  const runOne = async () => {
    if (task) await session.start({ ...options, taskId: task.id, orgType: task.org_type }, setup.model, task.query);
  };
  async function runSet(q: Selection) {
    try {
      const { tag } = await startBatch({
        harness: setup.harness, model: setup.model, eval_mode: setup.evalMode, privacy_aware_prompt: setup.privacy,
        split: q.split, task_category: q.category, limit_per_category: q.perCategory, task_ids: q.ids,
      });
      await load();
      router.push(`/eval/batch?run=${encodeURIComponent(tag)}`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <div className={`${sh.app} ${sideOpen ? "" : sh.appCollapsed}`}>
      <EvalSidebar
        open={sideOpen} onToggle={() => setSideOpen((v) => !v)} batches={data?.batches ?? []} run={record?.run_id} fresh={record?.run_id}
        onError={(e) => setErr(errMsg(e))} onDeleted={(ids) => { if (record && ids.includes(record.run_id)) router.push("/eval"); }}
      />
      <section className={sh.main}>
        <header className={sh.header}>
          {single ? (
            <>
              <button className={s.back} disabled={!!live} onClick={() => router.push("/eval")}><Icon name="arrow" size={13} />返回题库</button>
              {task && <TaskId id={task.id} code={codeOf(task.task, task.id)} title={zh(task.id) ?? task.query} />}
            </>
          ) : <EvalTabs on="tasks" />}
          <span className={sh.grow} />
          {single && task && (
            <button className={`${sh.iconBtn} ${panelOpen ? sh.iconOn : ""}`} onClick={() => setPanelOpen((v) => !v)} aria-label="题目详情" title="题目详情">
              <Icon name="file" size={16} />
            </button>
          )}
        </header>
        <AnimatePresence>
          {err && (
            <motion.button className={cs.toast} initial={{ opacity: 0, y: -20, x: "-50%" }} animate={{ opacity: 1, y: 0, x: "-50%" }} exit={{ opacity: 0, y: -20, x: "-50%" }} onClick={() => setErr("")} title="关闭">
              <Icon name="alert" size={14} />{err}
            </motion.button>
          )}
        </AnimatePresence>

        {/* The list stays mounted, so going back keeps the filters and the scroll position. */}
        <main className={s.main} hidden={single}>
          <Library fresh={record?.run_id} onSelection={pick} onError={(e) => setErr(errMsg(e))} onOpen={(id) => {
            setTab("task");
            router.push(`/eval?task=${id}`);
          }} />
        </main>
        {single && (
          <main className={cs.thread} ref={list}>
            {task && !record && !live && (
              <motion.section className={s.question} initial={{ opacity: 0, y: 24, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}>
                <small>{SKILL_LABEL[task.skill]} · {codeOf(task.task, task.id)}</small>
                <p>{zh(task.id) ?? task.query}</p>
                <div className={s.difficulty}><b>难在哪</b>{introOf(task.task)}</div>
                {zh(task.id) && <details className={s.original}><summary>查看原题</summary>{task.query}</details>}
                <span>{task.interactive ? "另一个模型会扮演客户，和 Agent 对话几轮后自动评分。" : "Agent 查完数据后回答一次，自动评分。"}</span>
              </motion.section>
            )}
            <Thread questionZh={zh(taskId)} session={session} list={list} onScore={() => { setPanelOpen(true); setTab("score"); }} onRetry={() => void runOne()} />
          </main>
        )}

        {single ? (
          <RunBar setup={setup} what={live ? "评测中" : record ? "重新评测" : "单题评测"} note={record && !live ? "可以换个模型或 Agent 再试" : undefined}
            action={record ? "重新运行" : "运行"} disabled={!task || !setup.model} onRun={runOne} onStop={session.stop} running={!!live} stopping={session.stopping} />
        ) : (
          <RunBar setup={setup} what={picked ? `${picked.count.toLocaleString()} 题 · ${picked.name}` : "加载中…"}
            note={picked?.blocked ?? "点击题目可单独运行"}
            action={picked ? `运行 ${picked.count.toLocaleString()} 题` : "运行"} confirm={picked && picked.count > 60 ? `确认运行 ${picked.count.toLocaleString()} 题` : undefined}
            disabled={!picked?.count || !!picked.blocked || !setup.model} onRun={() => runSet(picked!)} />
        )}
      </section>

      {single && panelOpen && task && (
        <Panel
          tab={tab} onTab={setTab} onClose={() => setPanelOpen(false)}
          trace={project && record?.trace_id ? `${project}/traces/${record.trace_id}` : null}
          tabs={[
            { id: "task", label: "题目", body: <TaskMeta task={task} aided={(record && !live ? record.eval_mode : setup.evalMode) === "aided"} /> },
            { id: "score", label: "评分", body: record && !live
              ? <Verify record={record} expected={task.answer} revisedFrom={task.revisedFrom} />
              : <p className={s.hint}>运行后这里会显示对错和原因。</p> },
            { id: "data", label: "数据", body: <Db orgType={task.org_type} /> },
          ]}
        />
      )}
    </div>
  );
}
