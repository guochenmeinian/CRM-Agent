"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  envStatus, getRun, getTask, listRecent, listTasks, streamRun, SPLIT_LABEL,
  type Check, type EnvStatus, type RunRecord, type RunSummary, type TaskDetail, type TaskRow,
} from "@/lib/api";
import { panelWidth } from "@/lib/panel";
import { fmtMs, num } from "@/lib/tools";
import Icon from "./Icon";
import Markdown from "./Markdown";
import Mascot from "./Mascot";
import ModelPicker, { useModelChoice } from "./ModelPicker";
import RunView, { applyEvent, stepsOf, type CodeStep } from "./RunView";
import Sidebar from "./Sidebar";
import TaskPicker from "./TaskPicker";
import Transcript from "./Transcript";
import Verify from "./Verify";
import { ChangesView, SeedView } from "./Tables";
import styles from "./Chat.module.css";
import ps from "./EnvPanel.module.css";
import ts from "./Trace.module.css";
import x from "./Thread.module.css";

/* 对话 = 一道题的一次运行。
 *   左：新对话、评测和最近的对话
 *   中：题目指令 → agent 逐步写代码、执行 → 回答和单元测试
 *   右：题目（主管、时间、应用）和测试结果
 * 地址栏 ?task=<题号> 是选好还没发送的题，?run=<运行 id> 是一次运行。 */

type Live = { steps: CodeStep[]; checks: Check[] | null; error: string; started: number; stage: string; runId: string; instruction: string };
type PanelTab = "task" | "data" | "changes" | "tests";
const errMsg = (e: unknown) => String(e instanceof Error ? e.message : e);

/* 点一下复制 */
function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (text: string) => { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200); };
  return [copied, copy] as const;
}

function SessionId({ id }: { id: string }) {
  const [copied, copy] = useCopy();
  return (
    <button className={styles.sid} title={`session ${id}`} onClick={() => copy(id)}>
      {copied ? <><Icon name="check" size={11} />已复制</> : <>session {id.slice(0, 8)}</>}
    </button>
  );
}

function TaskId({ id, title }: { id: string; title: string }) {
  const [copied, copy] = useCopy();
  return (
    <button className={styles.taskTag} onClick={() => copy(id)} title={title}>
      <Icon name={copied ? "check" : "flag"} size={12} /><code>{copied ? "已复制" : id}</code>
    </button>
  );
}

/* ---------- 执行过程：一行摘要，点开是每一步的代码和输出 ---------- */
function Trace({ steps, done, live, elapsed }: { steps: CodeStep[]; done: boolean; live: boolean; elapsed: number }) {
  const [open, setOpen] = useState(live);
  const was = useRef(done);
  useEffect(() => {
    if (done && !was.current) { was.current = true; const t = setTimeout(() => setOpen(false), 900); return () => clearTimeout(t); }
  }, [done]);
  const calls = steps.flatMap(s => s.calls);
  const cur = steps[steps.length - 1];
  const label = done
    ? (calls.length ? `执行了 ${calls.length} 段代码` : "没有执行代码")
    : !cur ? "准备环境" : cur.calls.some(c => c.pending) ? "执行代码中" : !cur.done ? "思考中" : "读取输出";
  return (
    <section className={`${ts.trace} ${open ? ts.open : ""}`}>
      <button className={ts.bar} onClick={() => setOpen(v => !v)} aria-expanded={open}>
        {live && !done ? <i className={ts.ring} /> : <Icon name="code" size={13} />}
        <span>{label}</span>
        <small>{fmtMs(elapsed)}</small>
        <Icon name="arrow" size={12} className={ts.chev} />
      </button>
      <div className={ts.collapse}>
        <div><div className={x.traceBody}><RunView steps={steps} live={live && !done} checks={null} /></div></div>
      </div>
    </section>
  );
}

/* ---------- 一轮回答 ---------- */
function AssistantTurn({ r, live, onTests, onLog }: { r: RunRecord | null; live: Live | null; onTests: () => void; onLog: () => void }) {
  const done = !!r;
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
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
    <article className={`${styles.answer} ${r?.error ? styles.answerError : ""}`}>
      <div className={styles.answerHead}>
        <span className={styles.answerMark}><Mascot size={22} mood={mood} /></span>
        {!done ? <span className={styles.thinking}>{thinking}</span>
          : r.error ? <span className={`${styles.badge} ${styles.badgeWarn}`}><Icon name="alert" size={12} />运行出错</span>
          : !r.completed ? <span className={`${styles.badge} ${styles.badgeWarn}`}>没交卷</span>
          : null}
      </div>

      <Trace steps={steps} done={done} live={!!live} elapsed={elapsed} />

      {done && (
        <div className={live ? "" : styles.reveal}>
          {r.answer && <div className={styles.answerBody}><Markdown text={r.answer} /></div>}
          {r.error && <div className={styles.errBox}>{r.error}</div>}
          {r.checks_total > 0 && (
            <div className={styles.effects}>
              <button className={`${styles.effect} ${r.passed ? styles.effectOk : styles.effectBad}`} onClick={onTests}>
                <Icon name={r.passed ? "check" : "alert"} size={12} />{r.passed ? "结果正确" : "结果不对"}
              </button>
            </div>
          )}
          <div className={styles.actions}>
            <button onClick={async () => { await navigator.clipboard.writeText(r.answer); setCopied(true); setTimeout(() => setCopied(false), 1400); }}
              disabled={!r.answer}><Icon name={copied ? "check" : "copy"} size={14} />{copied ? "已复制" : "复制"}</button>
            <button onClick={onLog}><Icon name="layers" size={14} />完整上下文</button>
            <small className={styles.elapsed}>
              {[fmtMs(r.ms), `${r.steps} 步`, r.tokens ? `${num(r.tokens.prompt + r.tokens.output)} tokens` : "", r.cost != null ? `$${r.cost.toFixed(4)}` : ""]
                .filter(Boolean).join(" · ")}
            </small>
          </div>
        </div>
      )}
    </article>
  );
}

/* ---------- 右侧：题目和测试 ---------- */
function Panel({ task, checks, answer, record, tab, onTab, onClose }: {
  task: TaskDetail; checks: Check[] | null; answer?: string; record: RunRecord | null;
  tab: PanelTab; onTab: (t: PanelTab) => void; onClose: () => void;
}) {
  const [w] = useState(() => Math.min(panelWidth(), 460));
  const sup = task.supervisor;
  if ((tab === "changes" && !record) || (tab === "tests" && record?.free)) tab = "task";
  const nOk = checks?.filter(c => c.passed).length ?? 0;
  return (
    <aside className={ps.panel} style={{ width: w }}>
      <div className={ps.head}>
        <div className={ps.tabs}>
          <button className={tab === "task" ? ps.tabOn : ""} onClick={() => onTab("task")}>题目</button>
          <button className={tab === "data" ? ps.tabOn : ""} onClick={() => onTab("data")}>数据</button>
          {record && <button className={tab === "changes" ? ps.tabOn : ""} onClick={() => onTab("changes")}>改动</button>}
          {!record?.free && <button className={tab === "tests" ? ps.tabOn : ""} onClick={() => onTab("tests")}>结果</button>}
        </div>
        <button className={ps.close} onClick={onClose} aria-label="关闭"><Icon name="x" size={16} /></button>
      </div>
      <div className={ps.body}>
        {tab === "task" ? (
          <div className={x.task}>
            <p className={x.instruction}>{task.instruction}</p>
            <dl className={x.meta}>
              <dt>主管</dt><dd>{sup.first_name} {sup.last_name}</dd>
              <dt>邮箱</dt><dd>{sup.email}</dd>
              <dt>电话</dt><dd>{sup.phone_number}</dd>
              <dt>时间</dt><dd>{task.datetime.replace("T", " ")}</dd>
              {task.difficulty != null && <><dt>难度</dt><dd>{task.difficulty}</dd></>}
              {task.apps?.length ? <><dt>应用</dt><dd>{task.apps.join("、")}</dd></> : null}
              <dt>题号</dt><dd><code>{task.task_id}</code></dd>
            </dl>
          </div>
        ) : tab === "data" ? <SeedView taskId={task.task_id} />
          : tab === "changes" ? (record ? <ChangesView changes={record.changes} /> : null)
          : checks?.length ? <Verify checks={checks} answer={answer} expected={task.expected_answer} expectedFirst={task.expected_first} />
          : <p className={ps.quiet}>还没有测试结果</p>}
      </div>
    </aside>
  );
}

export default function Chat() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const taskParam = params.get("task") ?? "";
  const runParam = params.get("run") ?? "";

  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [recent, setRecent] = useState<RunSummary[]>([]);
  const [servers, setServers] = useState<EnvStatus[]>([]);
  const [record, setRecord] = useState<RunRecord | null>(null);
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [err, setErr] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [panelTab, setPanelTab] = useState<PanelTab>("task");
  const [logOpen, setLogOpen] = useState(false);
  const [input, setInput] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const { models, model, choose } = useModelChoice();

  const go = useCallback((q: { task?: string; run?: string }) => {
    const sp = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
    router.push(sp.size ? `${path}?${sp}` : path);
  }, [router, path]);

  const refreshList = useCallback(() => {
    listRecent().then(setRecent).catch(() => undefined);
    listTasks().then(d => setTasks(d.tasks)).catch(e => setErr(errMsg(e)));
  }, []);
  useEffect(() => {
    refreshList();
    envStatus().then(setServers).catch(() => setServers([]));
  }, [refreshList]);

  useEffect(() => {
    setRecord(null);
    if (!runParam) return;
    getRun(runParam).then(setRecord).catch(e => setErr(errMsg(e)));
  }, [runParam]);

  const taskId = live ? task?.task_id ?? "" : runParam ? record?.task_id ?? "" : taskParam;
  useEffect(() => {
    if (!taskId) { if (!live) setTask(null); return; }
    if (task?.task_id === taskId) return;
    getTask(taskId).then(setTask).catch(e => setErr(errMsg(e)));
  }, [taskId, task?.task_id, live]);

  // 选了题还没跑：输入框里先放原题指令，改了就是自由提问
  // 只在刚选题的时候放一次，跑完回到同一题不再填
  const filled = useRef("");
  useEffect(() => {
    if (!taskParam || runParam) { filled.current = ""; return; }
    if (task?.task_id === taskParam && filled.current !== taskParam && !live) { filled.current = taskParam; setInput(task.instruction); }
  }, [task, taskParam, runParam, live]);

  const scrollDown = useCallback(() => {
    const el = listRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 400) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);
  const grown = live ? live.steps.reduce((a, s) => a + s.text.length + s.calls.length * 1000 + s.calls.filter(c => !c.pending).length, 0) : 0;
  useEffect(() => { if (live) scrollDown(); }, [grown, live, scrollDown]);

  function newChat() {
    if (live) return;
    go({});
    setPickerOpen(true);
  }
  // ⌘K 新对话
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); newChat(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function send() {
    if (!task || live) return;
    const instruction = input.trim() || task.instruction;
    filled.current = task.task_id;
    setInput("");
    const ctl = new AbortController();
    abortRef.current = ctl;
    setRecord(null);
    go({ task: task.task_id });
    let cur: Live = { steps: [], checks: null, error: "", started: Date.now(), stage: "", runId: "", instruction };
    setLive(cur);
    try {
      await streamRun(task.task_id, model, e => {
        if (e.type === "status") cur = { ...cur, stage: e.stage };
        else if (e.type === "verify") cur = { ...cur, checks: e.checks };
        else if (e.type === "error") cur = { ...cur, error: e.message };
        else if (e.type === "result") cur = { ...cur, runId: e.record.run_id };
        else cur = { ...cur, steps: applyEvent(cur.steps, e) };
        setLive(cur);
      }, ctl.signal, instruction);
    } catch (e) {
      if (!ctl.signal.aborted) cur = { ...cur, error: errMsg(e) };
    }
    abortRef.current = null;
    if (cur.runId) {
      try { setRecord(await getRun(cur.runId)); } catch { /* 下面按 id 再取 */ }
      go({ run: cur.runId });
    } else if (cur.error) setErr(cur.error);
    setLive(null);
    refreshList();
  }

  function onComposerKey(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  }

  const titleOf = (id: string) => tasks?.find(t => t.task_id === id)?.instruction ?? id;
  const known = new Set((tasks ?? []).map(t => t.task_id));
  const history = recent.filter(r => known.has(r.task_id));
  const active = !!task;
  const hasTurn = !!live || !!record;
  const checks = live ? live.checks : record?.checks ?? null;

  return (
    <div className={`${styles.app} ${sidebarOpen ? "" : styles.appCollapsed}`}>
      <Sidebar open={sidebarOpen} onToggle={() => setSidebarOpen(v => !v)} servers={servers} nav={<>
        <button onClick={newChat} disabled={!!live} className={!active ? styles.envOn : ""}>
          <Icon name="plus" size={16} />新对话
        </button>
        <Link href="/eval" className={styles.evalLink}><Icon name="chart" size={16} />评测</Link>
      </>}>
        <div className={styles.history}>
          <div className={styles.historyTitle}><span>最近</span></div>
          {tasks && history.length === 0 && <div className={styles.historyEmpty}>还没有对话</div>}
          {history.map(r => (
            <div key={r.run_id} className={`${styles.historyItem} ${r.run_id === runParam ? styles.historyActive : ""}`}
              onClick={() => !live && go({ run: r.run_id })} title={r.instruction || titleOf(r.task_id)}>
              <Icon name="chat" size={15} className={styles.historyIcon} />
              <span>{r.instruction || titleOf(r.task_id)}</span>
              <i className={`${x.mark} ${r.error ? x.markErr : r.free ? "" : r.passed ? x.markOk : x.markBad}`} />
            </div>
          ))}
        </div>
      </Sidebar>

      <section className={styles.main}>
        <header className={styles.header}>
          {task && (
            <TaskId id={task.task_id} title={task.instruction} />
          )}
          {!live && record && <SessionId id={record.run_id} />}
          <span className={styles.grow} />
          {!live && record && (
            <button className={styles.iconBtn} onClick={() => setLogOpen(true)} aria-label="完整上下文"><Icon name="layers" size={16} /></button>
          )}
          {task && (
            <button className={`${styles.iconBtn} ${panelOpen ? styles.iconOn : ""}`} onClick={() => setPanelOpen(v => !v)} aria-label="题目面板">
              <Icon name="file" size={16} />
            </button>
          )}
        </header>

        {err && <div className={styles.toast} onClick={() => setErr("")}><Icon name="alert" size={14} />{err}</div>}

        <main className={`${styles.thread} ${hasTurn ? "" : styles.threadEmpty}`} ref={listRef}>
          {!hasTurn && !runParam && (
            <div className={`${styles.hero} ${x.hero}`}>
              <Mascot size={56} track />
              <div className={styles.startRow}>
                <button className={styles.startBtn} onClick={() => setPickerOpen(true)}>
                  <Icon name="flag" size={16} /><span><b>{task ? "换一道题" : "选一道题"}</b></span>
                </button>
                <Link className={styles.startBtn} href="/eval">
                  <Icon name="chart" size={16} /><span><b>跑一批评测</b></span>
                </Link>
              </div>
            </div>
          )}

          {task && hasTurn && <div className={styles.userRow}><div className={styles.userBubble}>{live ? live.instruction : record?.instruction || task.instruction}</div></div>}
          {hasTurn && (
            <AssistantTurn key={live ? "live" : record?.run_id} r={live ? null : record} live={live}
              onTests={() => { setPanelOpen(true); setPanelTab("tests"); }} onLog={() => setLogOpen(true)} />
          )}
        </main>

        <footer className={styles.composer}>
          <div className={`${styles.inputBox} ${input.length > 50 || input.includes("\n") ? styles.inputTall : ""}`} onClick={() => !task && setPickerOpen(true)}>
            <div className={styles.field}>
              <textarea value={input} onChange={e => setInput(e.target.value)} onKeyDown={onComposerKey} readOnly={!task}
                rows={Math.min(5, Math.max(1, Math.ceil(input.length / 48), input.split("\n").length))}
                placeholder={task ? "提问，或留空重跑原题" : "选一道题"} />
            </div>
            <ModelPicker models={models} value={model} onChange={choose} disabled={!!live} up />
            {live
              ? <button className={styles.sendBtn} aria-label="停止" onClick={() => abortRef.current?.abort()}><Icon name="stop" size={15} /></button>
              : <button className={styles.sendBtn} aria-label="发送" onClick={e => { e.stopPropagation(); send(); }} disabled={!task}><Icon name="send" size={17} /></button>}
          </div>
          <p className={styles.footnote}>Enter 发送 · ⌘K 新对话</p>
        </footer>
      </section>

      {task && panelOpen && (
        <Panel task={task} checks={checks} answer={live ? undefined : record?.answer} record={live ? null : record} tab={panelTab} onTab={setPanelTab} onClose={() => setPanelOpen(false)} />
      )}

      {logOpen && record && !live && <Transcript record={record} onClose={() => setLogOpen(false)} />}

      {pickerOpen && (
        <TaskPicker tasks={tasks} current={task?.task_id ?? null} onClose={() => setPickerOpen(false)}
          onPick={id => { setPickerOpen(false); setRecord(null); go({ task: id }); setPanelOpen(true); setPanelTab("task"); }} />
      )}
    </div>
  );
}
