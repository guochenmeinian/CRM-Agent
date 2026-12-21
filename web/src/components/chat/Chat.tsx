"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  deleteThread,
  deleteThreads,
  envStatus,
  getObs,
  getTask,
  getThread,
  listRecent,
  listTasks,
  ORG_TYPES,
  streamRun,
  type EnvStatus,
  type EvalMode,
  type OrgType,
  type RunRecord,
  type RunSummary,
  type TaskDetail,
  type TaskRow,
} from "@/lib/api";
import Icon from "../ui/Icon";
import { useModelChoice } from "../ui/ModelPicker";
import Sidebar from "../ui/Sidebar";
import Panel, { type PanelTab } from "../panel/Panel";
import { SessionId, TaskId } from "./Chips";
import Composer from "./Composer";
import { applyEvent } from "./Steps";
import Questions, { QuizTabs } from "./Questions";
import Transcript from "./Transcript";
import Turn, { type Live } from "./Turn";
import sh from "../ui/Shell.module.css";
import s from "./Chat.module.css";

export type Mode = "chat" | "question";

const errMsg = (e: unknown) => String(e instanceof Error ? e.message : e);

const SAMPLE_QUERIES = [
  "What is the total number of high-priority Cases grouped by Status?",
  "Find one Lead with a VoiceCallTranscript__c record and summarize the customer's budget and timeline.",
  "List the top 3 Needs Review Quotes ordered by total QuoteLineItem amount.",
];

export default function Chat({ mode = "chat" }: { mode?: Mode }) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const quiz = mode === "question";
  const taskParam = quiz ? (params.get("task") ?? "") : "";
  const runParam = params.get("run") ?? "";

  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [recent, setRecent] = useState<RunSummary[]>([]);
  const [servers, setServers] = useState<EnvStatus[]>([]);
  const [turns, setTurns] = useState<RunRecord[]>([]);
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [err, setErr] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [justRan, setJustRan] = useState("");
  const [panelOpen, setPanelOpen] = useState(true);
  const [panelTab, setPanelTab] = useState<PanelTab>("task");
  const [logOf, setLogOf] = useState<RunRecord | null>(null);
  const [input, setInput] = useState("");
  const [orgType, setOrgType] = useState<OrgType>("b2b");
  const [evalMode, setEvalMode] = useState<EvalMode>("aided");
  const [privacyAware, setPrivacyAware] = useState(false);
  const [armed, setArmed] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkArmed, setBulkArmed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const { models, model, choose } = useModelChoice();
  const [lfProject, setLfProject] = useState<string | null>(null);

  useEffect(() => {
    getObs()
      .then((o) => setLfProject(o.project))
      .catch(() => undefined);
  }, []);

  const go = useCallback(
    (q: { task?: string; run?: string }) => {
      const sp = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
      router.push(sp.size ? `${path}?${sp}` : path);
    },
    [router, path],
  );

  const refreshList = useCallback(() => {
    listRecent()
      .then(setRecent)
      .catch(() => undefined);
    if (!quiz) return;
    listTasks()
      .then((d) => setTasks(d.tasks))
      .catch((e) => setErr(errMsg(e)));
  }, [quiz]);

  useEffect(() => {
    if (window.innerWidth <= 900) setSidebarOpen(false);
    if (window.innerWidth <= 1000) setPanelOpen(false);
    refreshList();
    envStatus()
      .then(setServers)
      .catch(() => setServers([]));
  }, [refreshList]);

  useEffect(() => {
    if (!runParam) {
      setTurns([]);
      return;
    }
    if (turns.some((t) => t.run_id === runParam)) return;
    let current = true;
    getThread(runParam)
      .then((t) => {
        if (current) setTurns(t);
      })
      .catch((e) => {
        if (current) setErr(errMsg(e));
      });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runParam]);

  const first = turns[0];
  const defaultFreeTaskId = orgType === "b2c" ? "b2c_0000" : "b2b_0000";
  const taskId = live ? (task?.id ?? "") : first ? first.task_id : runParam ? "" : quiz ? taskParam : defaultFreeTaskId;

  useEffect(() => {
    if (!taskId) {
      if (!live) setTask(null);
      return;
    }
    if (task?.id === taskId) return;
    let current = true;
    getTask(taskId)
      .then((t) => {
        if (current) setTask(t);
      })
      .catch((e) => {
        if (current) setErr(errMsg(e));
      });
    return () => {
      current = false;
    };
  }, [taskId, task?.id, live]);

  const grown = live
    ? live.steps.reduce((a, st) => a + st.text.length + st.calls.length * 1000 + st.calls.filter((c) => !c.pending).length, 0)
    : 0;
  useEffect(() => {
    const el = listRef.current;
    if (live && el && el.scrollHeight - el.scrollTop - el.clientHeight < 400) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        newChat();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const last = turns.at(-1);
  const canSend = !live && !!task && task.id === taskId && (quiz ? !!(taskParam || first) : !!input.trim());

  async function send() {
    if (!canSend || !task) return;
    const queryText = quiz ? task.query : input.trim();
    const free = !quiz;
    if (!quiz) setInput("");
    const ctl = new AbortController();
    abortRef.current = ctl;
    let cur: Live = {
      steps: [],
      reward: null,
      score: null,
      error: "",
      started: Date.now(),
      stage: "",
      runId: "",
      query: queryText,
      free,
    };
    setLive(cur);
    try {
      await streamRun(
        {
          taskId: task.id,
          orgType: quiz ? task.org_type : orgType,
          evalMode,
          privacyAwarePrompt: privacyAware,
          instruction: quiz ? undefined : queryText,
          parent: quiz ? undefined : last?.run_id,
        },
        model,
        (e) => {
          if (e.type === "status") cur = { ...cur, stage: e.stage };
          else if (e.type === "reward") cur = { ...cur, reward: e.reward, score: e.score };
          else if (e.type === "error") cur = { ...cur, error: e.message };
          else if (e.type === "result") cur = { ...cur, runId: e.record.run_id };
          else cur = { ...cur, steps: applyEvent(cur.steps, e) };
          setLive(cur);
        },
        ctl.signal,
      );
    } catch (e) {
      if (!ctl.signal.aborted) cur = { ...cur, error: errMsg(e) };
    }
    abortRef.current = null;
    if (cur.runId) {
      try {
        const all = await getThread(cur.runId);
        setTurns(all);
        setJustRan(cur.runId);
        go({ run: all[0]?.run_id ?? cur.runId });
      } catch (e) {
        setErr(errMsg(e));
      }
    } else if (cur.error) setErr(cur.error);
    setLive(null);
    refreshList();
  }

  const history = (() => {
    const roots = new Map<string, RunSummary>();
    for (const r of recent) {
      if (Boolean(r.free) !== !quiz) continue;
      const tid = r.thread || r.run_id;
      if (!r.parent || !roots.has(tid)) roots.set(tid, r);
    }
    return [...roots.values()];
  })();

  function togglePick(id: string) {
    setBulkArmed(false);
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function removeOne(id: string) {
    if (armed !== id) {
      setArmed(id);
      return;
    }
    setArmed("");
    try {
      await deleteThread(id);
      if (first && (first.thread || first.run_id) === id) newChat();
      refreshList();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function removePicked() {
    if (!picked.size) return;
    if (!bulkArmed) {
      setBulkArmed(true);
      return;
    }
    setBulkArmed(false);
    const ids = [...picked];
    try {
      await deleteThreads(ids);
      setPicked(new Set());
      setPicking(false);
      if (first && ids.includes(first.thread || first.run_id)) newChat();
      refreshList();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const hasTurn = turns.length > 0 || !!live;
  const openTests = () => {
    setPanelOpen(true);
    setPanelTab("tests");
  };
  const traceUrl = lfProject && last?.trace_id ? `${lfProject}/traces/${last.trace_id}` : null;

  return (
    <div className={`${sh.app} ${sidebarOpen ? "" : sh.appCollapsed}`}>
      <Sidebar
        open={sidebarOpen}
        onToggle={() => setSidebarOpen((v) => !v)}
        servers={servers}
        nav={
          <>
            <Link href="/" className={!quiz ? sh.envOn : ""}>
              <Icon name="chat" size={16} />
              Sandbox Query
            </Link>
            <Link href="/eval" className={quiz ? sh.envOn : ""}>
              <Icon name="chart" size={16} />
              Evaluation
            </Link>
          </>
        }
      >
        <div className={sh.history}>
          <div className={sh.historyTitle}>
            <span>{quiz ? "Recent Runs" : "Sessions"}</span>
            <span className={sh.grow} />
            {history.length > 0 && (
              <button
                className={sh.historyAct}
                onClick={() => {
                  setPicking((v) => !v);
                  setPicked(new Set());
                  setBulkArmed(false);
                }}
              >
                {picking ? "Done" : "Manage"}
              </button>
            )}
            <button className={sh.historyAct} onClick={newChat} disabled={!!live} title="New (⌘K)">
              <Icon name="plus" size={14} />
            </button>
          </div>
          {!history.length && <div className={sh.historyEmpty}>{quiz ? "No single-task runs yet" : "No sessions yet"}</div>}
          {history.map((r) => {
            const active = first && (first.thread || first.run_id) === (r.thread || r.run_id);
            return (
              <div
                key={r.run_id}
                className={`${sh.historyItem} ${active ? sh.historyActive : ""}`}
                onClick={() => (picking ? togglePick(r.run_id) : go({ run: r.run_id }))}
                onMouseLeave={() => armed === r.run_id && setArmed("")}
              >
                {picking ? (
                  <input type="checkbox" checked={picked.has(r.run_id)} onChange={() => togglePick(r.run_id)} onClick={(e) => e.stopPropagation()} />
                ) : (
                  <Icon name={quiz ? "file" : "chat"} size={14} className={sh.historyIcon} />
                )}
                <span>{quiz ? `${r.task_id} · ${r.task}` : r.query}</span>
                {!picking && (
                  <button
                    className={`${sh.delBtn} ${armed === r.run_id ? sh.delArmed : ""}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void removeOne(r.run_id);
                    }}
                    aria-label="Delete"
                  >
                    {armed === r.run_id ? "Confirm" : <Icon name="x" size={12} />}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {picking && (
          <div className={sh.bulkBar}>
            <button
              onClick={() => {
                setBulkArmed(false);
                setPicked(picked.size === history.length ? new Set() : new Set(history.map((r) => r.run_id)));
              }}
            >
              {picked.size === history.length ? "None" : "All"}
            </button>
            <span className={sh.grow} />
            <button
              className={`${sh.bulkDel} ${bulkArmed ? sh.bulkArmed : ""}`}
              disabled={!picked.size}
              onMouseLeave={() => setBulkArmed(false)}
              onClick={() => void removePicked()}
            >
              {bulkArmed ? `Confirm (${picked.size})` : `Delete${picked.size ? ` (${picked.size})` : ""}`}
            </button>
          </div>
        )}
      </Sidebar>

      <section className={sh.main}>
        <header className={sh.header}>
          {quiz && <QuizTabs on="one" />}
          {task && quiz && <TaskId id={task.id} title={task.query} />}
          {!live && first && <SessionId id={first.run_id} />}
          <span className={sh.grow} />
          <span className={s.agentTag}>LangGraph ReAct</span>
          {!quiz && !first && (
            <select
              aria-label="Salesforce Org"
              value={orgType}
              onChange={(e) => setOrgType(e.target.value as OrgType)}
              className={s.agentTag}
              style={{ cursor: "pointer" }}
            >
              {ORG_TYPES.map((o) => (
                <option key={o} value={o}>
                  Org: {o.toUpperCase()}
                </option>
              ))}
            </select>
          )}
          {quiz && !first && !live && (
            <>
              <select
                aria-label="eval_mode"
                value={evalMode}
                onChange={(e) => setEvalMode(e.target.value as EvalMode)}
                className={s.agentTag}
                style={{ cursor: "pointer" }}
              >
                <option value="aided">eval_mode: aided</option>
                <option value="default">eval_mode: default</option>
              </select>
              <label className={s.agentTag} style={{ display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                <input type="checkbox" checked={privacyAware} onChange={(e) => setPrivacyAware(e.target.checked)} />
                privacy_aware_prompt
              </label>
            </>
          )}
          {task && (
            <button className={`${sh.iconBtn} ${panelOpen ? sh.iconOn : ""}`} onClick={() => setPanelOpen((v) => !v)} aria-label="Inspector">
              <Icon name="file" size={16} />
            </button>
          )}
        </header>

        {err && (
          <div className={s.toast} onClick={() => setErr("")}>
            <Icon name="alert" size={14} />
            {err}
          </div>
        )}

        <main className={`${s.thread} ${hasTurn ? "" : s.threadEmpty}`} ref={listRef}>
          {!quiz && !hasTurn && !runParam && (
            <div className={s.hero}>
              <div className={s.welcome}>
                <small>SALESFORCE AI RESEARCH · CRMARENA-PRO</small>
                <h1>CRM Agent Sandbox</h1>
                <p>
                  Interact directly with the official Salesforce {orgType.toUpperCase()} instance via LangGraph ReAct SOQL &amp; SOSL execution, and inspect all 27 CRM objects in the right-hand data viewer.
                </p>
              </div>
              <div className={s.ideas}>
                {SAMPLE_QUERIES.map((p, i) => (
                  <button key={p} onClick={() => setInput(p)}>
                    <b>{["Service Cloud", "Voice Transcripts", "CPQ Quotes"][i]}</b>
                    <span>{p}</span>
                    <strong>↗</strong>
                  </button>
                ))}
              </div>
              <Link className={s.explore} href="/eval">
                Open CRMArena-Pro Benchmark Evaluation (8,560 tasks) →
              </Link>
            </div>
          )}
          {quiz && !hasTurn && !runParam && (
            <Questions
              tasks={tasks ?? []}
              current={taskParam || null}
              onPick={(id) => {
                go({ task: id });
                setPanelOpen(true);
                setPanelTab("task");
              }}
            />
          )}

          {turns.map((t, i) => (
            <div key={t.run_id}>
              <div className={s.userRow}>
                <div className={s.userBubble}>{t.query}</div>
              </div>
              <Turn
                r={t}
                live={null}
                last={i === turns.length - 1 && !live}
                still={t.run_id === justRan}
                onTests={openTests}
                onLog={() => setLogOf(t)}
              />
            </div>
          ))}
          {live && (
            <div>
              <div className={s.userRow}>
                <div className={s.userBubble}>{live.query}</div>
              </div>
              <Turn key="live" r={null} live={live} onTests={openTests} onLog={() => undefined} />
            </div>
          )}
        </main>

        {(!quiz || taskParam || first) && (
          <Composer
            value={quiz ? ((taskParam || first) && task ? task.query : "") : input}
            onChange={setInput}
            ready={!!task}
            canSend={canSend}
            running={!!live}
            fixed={quiz}
            placeholder={quiz ? "Select a CRMArena-Pro task above" : `Query Salesforce ${orgType.toUpperCase()} via SOQL / SOSL…`}
            models={models}
            model={model}
            onModel={choose}
            onSend={() => void send()}
            onStop={() => abortRef.current?.abort()}
          />
        )}
      </section>

      {panelOpen && task && (
        <Panel
          task={task}
          orgType={quiz ? task.org_type : orgType}
          graded={quiz}
          record={last ?? null}
          trace={traceUrl}
          tab={panelTab}
          onTab={setPanelTab}
          onClose={() => setPanelOpen(false)}
        />
      )}
      {logOf && <Transcript turns={turns} focus={logOf.run_id} onClose={() => setLogOf(null)} />}
    </div>
  );
}
