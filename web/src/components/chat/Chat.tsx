"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  deleteThread, deleteThreads, envStatus, getTask, getThread, listRecent, listTasks, streamRun,
  type EnvStatus, type RunRecord, type RunSummary, type TaskDetail, type TaskRow,
} from "@/lib/api";
import Icon from "../ui/Icon";
import Mascot from "../ui/Mascot";
import { useModelChoice } from "../ui/ModelPicker";
import Sidebar from "../ui/Sidebar";
import { usePeople } from "../ui/people";
import Panel, { type PanelTab } from "../panel/Panel";
import { SessionId, TaskId } from "./Chips";
import Composer from "./Composer";
import { applyEvent } from "./Steps";
import TaskPicker from "./TaskPicker";
import Transcript from "./Transcript";
import Turn, { type Live } from "./Turn";
import sh from "../ui/Shell.module.css";
import s from "./Chat.module.css";

/* 对话页 = 以某个人的身份和 agent 的一段对话，可以多轮。
 *   左：新对话、评测和最近的对话
 *   中：左上角选人；指令 → agent 逐段写代码、执行 → 回答，下一轮接着说
 *   右：用户（或题目）、数据、改动和结果
 * 不选题就在这个人"最干净"的世界里自由提问，不判分；选了题，第一轮发原题就判分。
 * 地址栏 ?task=<题号> 是选好还没发送的题，?run=<运行 id> 是一段对话（第一轮的 id）。 */

const errMsg = (e: unknown) => String(e instanceof Error ? e.message : e);

export default function Chat() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const taskParam = params.get("task") ?? "";
  const runParam = params.get("run") ?? "";

  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [recent, setRecent] = useState<RunSummary[]>([]);
  const [servers, setServers] = useState<EnvStatus[]>([]);
  const [turns, setTurns] = useState<RunRecord[]>([]);
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [err, setErr] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [panelTab, setPanelTab] = useState<PanelTab>("task");
  const [logOf, setLogOf] = useState<RunRecord | null>(null);
  const [input, setInput] = useState("");
  const [armed, setArmed] = useState("");   // 点了一次删除、等第二次确认的那段对话
  const [picking, setPicking] = useState(false);   // 侧栏多选
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkArmed, setBulkArmed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const { models, model, choose } = useModelChoice();
  const { people, person, pick } = usePeople();
  const who = person?.email ?? "";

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
    if (!runParam) { setTurns([]); return; }
    if (turns.some(t => t.run_id === runParam)) return;   // 刚跑完自己放进来的
    getThread(runParam).then(setTurns).catch(e => setErr(errMsg(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runParam]);

  // 世界：对话里的第一轮那道题 → 选好的题 → 这个人的默认世界
  const first = turns[0];
  const taskId = live ? task?.task_id ?? "" : first ? first.task_id : runParam ? "" : taskParam || person?.home || "";
  const graded = first ? !first.free : !!taskParam && !live?.free;
  useEffect(() => {
    if (!taskId) { if (!live) setTask(null); return; }
    if (task?.task_id === taskId) return;
    getTask(taskId).then(setTask).catch(e => setErr(errMsg(e)));
  }, [taskId, task?.task_id, live]);

  // 打开一段对话或选了一道题，左上角跟着换成那个人（每次打开只跟一次，之后手动换人不被改回来）
  const synced = useRef("");
  useEffect(() => {
    const key = first?.run_id || taskParam;
    if (!key || key === synced.current || task?.task_id !== taskId || !people.length) return;
    synced.current = key;
    const email = task.supervisor.email;
    if (email !== who && people.some(p => p.email === email)) pick(email, false);
  }, [first, taskParam, task, taskId, who, people, pick]);

  // 刚选题时输入框里放一次原题指令，改了就是自由提问；跑完回到同一题不再填
  const filled = useRef("");
  useEffect(() => {
    if (!taskParam || runParam) { filled.current = ""; return; }
    if (task?.task_id === taskParam && filled.current !== taskParam && !live) { filled.current = taskParam; setInput(task.instruction); }
  }, [task, taskParam, runParam, live]);

  // 跑的时候跟着滚到底（用户往上翻了就不跟）；打开一段对话时直接到底
  const grown = live ? live.steps.reduce((a, st) => a + st.text.length + st.calls.length * 1000 + st.calls.filter(c => !c.pending).length, 0) : 0;
  useEffect(() => {
    const el = listRef.current;
    if (live && el && el.scrollHeight - el.scrollTop - el.clientHeight < 400) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [grown, live]);
  useEffect(() => {
    const el = listRef.current;
    if (el && !live) el.scrollTo({ top: el.scrollHeight });
  }, [first?.run_id, turns.length, live]);

  function newChat() {
    if (live) return;
    setInput("");
    go({});
  }
  // ⌘K 新对话
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); newChat(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const last = turns.at(-1);
  // 原题模式下第一轮输入框留空 = 重跑原题；其余都要写点什么
  // 换了人或题以后，那个世界取回来之前不能发（不然会发到上一个世界里）
  const canSend = !live && !!task && task.task_id === taskId && (!!input.trim() || (!last && !!taskParam));

  async function send() {
    if (!canSend || !task) return;
    const instruction = input.trim() || task.instruction;
    const free = !!last || instruction !== task.instruction.trim();
    filled.current = task.task_id;
    setInput("");
    const ctl = new AbortController();
    abortRef.current = ctl;
    let cur: Live = { steps: [], checks: null, error: "", started: Date.now(), stage: "", runId: "", instruction, free };
    setLive(cur);
    try {
      await streamRun({ taskId: task.task_id, instruction, parent: last?.run_id }, model, e => {
        if (e.type === "status") cur = { ...cur, stage: e.stage };
        else if (e.type === "verify") cur = { ...cur, checks: e.checks };
        else if (e.type === "error") cur = { ...cur, error: e.message };
        else if (e.type === "result") cur = { ...cur, runId: e.record.run_id };
        else cur = { ...cur, steps: applyEvent(cur.steps, e) };
        setLive(cur);
      }, ctl.signal);
    } catch (e) {
      if (!ctl.signal.aborted) cur = { ...cur, error: errMsg(e) };
    }
    abortRef.current = null;
    if (cur.runId) {
      try {
        const all = await getThread(cur.runId);
        setTurns(all);
        go({ run: all[0]?.run_id ?? cur.runId });
      } catch (e) { setErr(errMsg(e)); }
    } else if (cur.error) setErr(cur.error);
    setLive(null);
    refreshList();
  }

  async function remove(id: string) {
    if (armed !== id) { setArmed(id); return; }
    setArmed("");
    try {
      await deleteThread(id);
      setRecent(rs => rs.filter(r => (r.thread || r.run_id) !== id));
      if ((first?.run_id ?? runParam) === id) go({});
    } catch (e) { setErr(errMsg(e)); }
  }

  async function removePicked() {
    if (!picked.size) return;
    if (!bulkArmed) { setBulkArmed(true); return; }
    try {
      await deleteThreads([...picked]);
      setRecent(rs => rs.filter(r => !picked.has(r.thread || r.run_id)));
      if (picked.has(first?.run_id ?? runParam)) go({});
      setPicked(new Set()); setPicking(false);
    } catch (e) { setErr(errMsg(e)); }
    setBulkArmed(false);
  }
  const togglePick = (id: string) => { setBulkArmed(false); setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  const stopPicking = () => { setPicking(false); setPicked(new Set()); setBulkArmed(false); };

  const titleOf = (id: string) => tasks?.find(t => t.task_id === id)?.instruction ?? id;
  const known = new Set((tasks ?? []).map(t => t.task_id));
  // 侧栏一段对话一项（第一轮）
  const history = recent.filter(r => known.has(r.task_id) && (!r.thread || r.thread === r.run_id));
  const hasTurn = !!live || turns.length > 0;
  const checks = graded ? (live && !last ? live.checks : first?.checks ?? null) : null;
  const mark = (r: RunSummary) => r.error ? s.markErr : r.free ? "" : r.passed ? s.markOk : s.markBad;
  const mine = person ? (tasks ?? []).filter(t => t.person === person.email) : tasks;
  const openTests = () => { setPanelOpen(true); setPanelTab("tests"); };

  return (
    <div className={`${sh.app} ${sidebarOpen ? "" : sh.appCollapsed}`}>
      <Sidebar open={sidebarOpen} onToggle={() => setSidebarOpen(v => !v)} servers={servers}
        people={people} person={person}
        facts={task ? [["世界时间", task.datetime.replace("T", " ")]] : []}
        onPick={p => { if (live) return; pick(p.email); if (taskParam || hasTurn || runParam) { setInput(""); go({}); } }} nav={<>
        <button onClick={newChat} disabled={!!live} className={!hasTurn && !runParam ? sh.envOn : ""}>
          <Icon name="plus" size={16} />新对话
        </button>
        <Link href="/eval" className={sh.evalLink}><Icon name="chart" size={16} />评测</Link>
      </>}>
        <div className={sh.history}>
          <div className={sh.historyTitle}>
            <span>最近</span>
            {history.length > 0 && !live && (
              <button className={sh.historyTool} onClick={() => (picking ? stopPicking() : setPicking(true))}>{picking ? "取消" : "选择"}</button>
            )}
          </div>
          {tasks && history.length === 0 && <div className={sh.historyEmpty}>还没有对话</div>}
          {history.map(r => (
            <div key={r.run_id} className={`${sh.historyItem} ${r.run_id === (first?.run_id ?? runParam) ? sh.historyActive : ""} ${picking && picked.has(r.run_id) ? sh.historyPicked : ""}`}
              onClick={() => picking ? togglePick(r.run_id) : !live && go({ run: r.run_id })} title={r.instruction || titleOf(r.task_id)}>
              {picking
                ? <i className={`${sh.check} ${picked.has(r.run_id) ? sh.checkOn : ""}`}>{picked.has(r.run_id) && <Icon name="check" size={11} />}</i>
                : <Icon name="chat" size={15} className={sh.historyIcon} />}
              <span>{r.instruction || titleOf(r.task_id)}</span>
              <i className={`${s.mark} ${mark(r)}`} />
              {!live && !picking && (
                <button aria-label="删除" data-armed={armed === r.run_id || undefined} onMouseLeave={() => armed === r.run_id && setArmed("")}
                  onClick={e => { e.stopPropagation(); void remove(r.run_id); }}>
                  {armed === r.run_id ? "删除" : <Icon name="trash" size={14} />}
                </button>
              )}
            </div>
          ))}
        </div>
        {picking && (
          <div className={sh.bulkBar}>
            <button onClick={() => { setBulkArmed(false); setPicked(picked.size === history.length ? new Set() : new Set(history.map(r => r.run_id))); }}>
              {picked.size === history.length ? "全不选" : "全选"}
            </button>
            <span className={sh.grow} />
            <button className={`${sh.bulkDel} ${bulkArmed ? sh.bulkArmed : ""}`} disabled={!picked.size}
              onMouseLeave={() => setBulkArmed(false)} onClick={() => void removePicked()}>
              {bulkArmed ? `确认删除 ${picked.size} 段` : `删除${picked.size ? ` ${picked.size} 段` : ""}`}
            </button>
          </div>
        )}
      </Sidebar>

      <section className={sh.main}>
        <header className={sh.header}>
          {task && graded && <TaskId id={task.task_id} title={task.instruction} />}
          {!live && first && <SessionId id={first.run_id} />}
          <span className={sh.grow} />
          {task && (
            <button className={`${sh.iconBtn} ${panelOpen ? sh.iconOn : ""}`} onClick={() => setPanelOpen(v => !v)} aria-label="面板">
              <Icon name="file" size={16} />
            </button>
          )}
        </header>

        {err && <div className={s.toast} onClick={() => setErr("")}><Icon name="alert" size={14} />{err}</div>}

        <main className={`${s.thread} ${hasTurn ? "" : s.threadEmpty}`} ref={listRef}>
          {!hasTurn && !runParam && (
            <div className={s.hero}>
              <Mascot size={96} track />
              <div className={s.startRow}>
                <button className={s.startBtn} onClick={() => setPickerOpen(true)}>
                  <Icon name="flag" size={16} /><span><b>{taskParam ? "换一道题" : "选一道题"}</b></span>
                </button>
                <Link className={s.startBtn} href="/eval">
                  <Icon name="chart" size={16} /><span><b>跑一批评测</b></span>
                </Link>
              </div>
            </div>
          )}

          {turns.map((t, i) => (
            <div key={t.run_id}>
              <div className={s.userRow}><div className={s.userBubble}>{t.instruction}</div></div>
              <Turn r={t} live={null} last={i === turns.length - 1 && !live} onTests={openTests} onLog={() => setLogOf(t)} />
            </div>
          ))}
          {live && (
            <div>
              <div className={s.userRow}><div className={s.userBubble}>{live.instruction}</div></div>
              <Turn key="live" r={null} live={live} onTests={openTests} onLog={() => undefined} />
            </div>
          )}
        </main>

        <Composer value={input} onChange={setInput} ready={!!task} canSend={canSend} running={!!live}
          placeholder={last ? "继续提问" : taskParam ? "提问，或留空重跑原题" : "提问"}
          models={models} model={model} onModel={choose}
          onSend={send} onStop={() => abortRef.current?.abort()} onPick={() => setPickerOpen(true)} />
      </section>

      {task && panelOpen && (
        <Panel task={task} graded={graded} checks={checks} answer={first?.answer} record={live ? null : last ?? null}
          tab={panelTab} onTab={setPanelTab} onClose={() => setPanelOpen(false)} />
      )}

      {logOf && <Transcript turns={turns.length ? turns : [logOf]} focus={logOf.run_id} onClose={() => setLogOf(null)} />}

      {pickerOpen && (
        <TaskPicker tasks={mine} current={taskParam || null} onClose={() => setPickerOpen(false)}
          onPick={id => { setPickerOpen(false); go({ task: id }); setPanelOpen(true); setPanelTab("task"); }} />
      )}
    </div>
  );
}
