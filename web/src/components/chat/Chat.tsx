"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { getObs, listRecent, ORG_TYPES, type OrgType, type RunRecord, type RunSummary } from "@/lib/api";
import { sourcesOf } from "@/lib/sources";
import Constellation from "../ui/Constellation";
import { harnessLabel } from "../ui/HarnessPicker";
import History, { threadsOf } from "../ui/History";
import Icon from "../ui/Icon";
import { useModelChoice } from "../ui/ModelPicker";
import { Segmented } from "../ui/Motion";
import Sidebar from "../ui/Sidebar";
import Db from "../panel/Db";
import Panel from "../panel/Panel";
import Sources from "../panel/Sources";
import Composer from "./Composer";
import Thread from "./Thread";
import { showChat } from "./liveRuns";
import { errMsg, useSession } from "./useSession";
import sh from "../ui/Shell.module.css";
import s from "./Chat.module.css";

const IDEAS = [
  ["Service cases", "Chart high-priority Cases by Status as bars, sorted by count. Show the total."],
  ["Call transcripts", "Find one Lead with a VoiceCallTranscript__c record and summarize the customer's budget and timeline."],
  ["Quotes", "List the top 3 Needs Review Quotes ordered by total QuoteLineItem amount."],
] as const;

export default function Chat() {
  const params = useSearchParams();
  const runParam = params.get("run") ?? "";

  const [recent, setRecent] = useState<RunSummary[]>([]);
  const [input, setInput] = useState("");
  const [orgChoice, setOrg] = useState<OrgType>("b2b");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [panelOpen, setPanelOpen] = useState(true);
  const [tab, setTab] = useState<"sources" | "data">("data");
  /** The answer shown in the Sources tab. The latest one unless the user chose another. */
  const [sourceRun, setSourceRun] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const { models, model, choose } = useModelChoice();

  const go = showChat;
  const refresh = useCallback(() => { listRecent().then(setRecent).catch(() => undefined); }, []);
  const session = useSession(runParam, go);
  const { turns, live, err, setErr } = session;
  const first = turns[0];
  const last = turns.at(-1);
  const org = first?.org_type ?? session.job?.org ?? orgChoice;
  const running = session.jobs.filter(j => j.chat);
  const activeIds = new Set(running.map(j => j.key));
  useEffect(refresh, [refresh,session.revision]);
  useEffect(() => { setInput(session.failedQuery); }, [runParam, session.failedQuery]);

  useEffect(() => {
    if (window.innerWidth <= 900) setSidebarOpen(false);
    if (window.innerWidth <= 1000) setPanelOpen(false);
    getObs().then((o) => setProject(o.project)).catch(() => undefined);
  }, [refresh]);

  useEffect(() => {
    setSourceRun(null);
    setFocus(null);
    setTab(first || live ? "sources" : "data");
  }, [first?.run_id, runParam]); // eslint-disable-line react-hooks/exhaustive-deps

  const sources = useMemo(() => {
    if (live) return sourcesOf([...turns.map((t) => t.calls), live.steps.flatMap((st) => st.calls)]);
    const upTo = turns.findIndex((t) => t.run_id === sourceRun);
    return sourcesOf((upTo < 0 ? turns : turns.slice(0, upTo + 1)).map((t) => t.calls));
  }, [turns, live, sourceRun]);

  function newChat() {
    setInput("");
    go("");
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

  function send(text = input.trim()) {
    if (live || !text || (runParam && !first && !session.failedQuery)) return;
    setInput("");
    setSourceRun(null);
    setFocus(null);
    setTab("sources");
    session.start({ orgType: org, harness: "crm-pi", instruction: text, parent: last?.run_id }, model, text);

  }

  function openSources(r: RunRecord, id: string | null) {
    setSourceRun(r.run_id);
    setFocus(id);
    setTab("sources");
    setPanelOpen(true);
  }

  const hasTurn = turns.length > 0 || !!live;
  const shownRun = turns.find((t) => t.run_id === sourceRun) ?? last;
  const records = !!shownRun && shownRun.harness !== "crmarena-react";

  return (
    <div className={`${sh.app} ${sidebarOpen ? "" : sh.appCollapsed}`}>
      <Sidebar open={sidebarOpen} onToggle={() => setSidebarOpen((v) => !v)} page="chat">
        <div className={sh.history}>
          {running.length > 0 && <section aria-label="Running conversations">
            <div className={sh.historyTitle}>In progress · {running.length}</div>
            {running.map(j => (
              <div key={j.key} className={sh.historyItem + (runParam === j.key ? " " + sh.historyActive : "")}>
                <i className={s.orb} />
                <button className={sh.historyOpen} aria-current={runParam === j.key || undefined}
                  title={j.live.query} onClick={() => go(j.key)}>{j.live.query}</button>
                <small>{j.stopping ? "Stopping" : j.replaying ? "Syncing" : "Live"}</small>
              </div>
            ))}
          </section>}
          <History
            title="Conversations" empty={running.length ? "" : "No conversations yet"} icon="chat"
            items={threadsOf(recent, true).filter(r => !activeIds.has(r.thread || r.run_id))}
            active={first && (first.thread || first.run_id)}
            label={(r) => r.query}
            onOpen={go}
            onDeleted={(ids) => {
              if (first && ids.includes(first.thread || first.run_id)) newChat();
              refresh();
            }}
            onError={(e) => setErr(errMsg(e))}
            add={<button onClick={newChat} title="New chat (⌘K)" aria-label="New chat"><Icon name="plus" size={14} /></button>}
          />
        </div>
      </Sidebar>

      <section className={sh.main}>
        <header className={sh.header}>
          {live && <span className={s.agentTag} role="status">{session.job?.replaying ? "Syncing missed events…" : live.runId ? "Live" : "Connecting…"}</span>}
          {first && <span className={s.agentTag}>{first.org_type.toUpperCase()} data · {harnessLabel(first.harness)}</span>}
          {!first && !live && (
            <Segmented label="Salesforce org" value={orgChoice} onChange={setOrg} options={ORG_TYPES.map((o) => [o, `${o.toUpperCase()} data`] as const)} />
          )}
          <span className={sh.grow} />
          <button className={`${sh.iconBtn} ${panelOpen ? sh.iconOn : ""}`} onClick={() => setPanelOpen((v) => !v)} aria-label="Sources and data" title="Sources and data">
            <Icon name="layers" size={16} />
          </button>
        </header>
        <AnimatePresence>
          {err && (
            <motion.button className={s.toast} initial={{ opacity: 0, y: -20, x: "-50%" }} animate={{ opacity: 1, y: 0, x: "-50%" }} exit={{ opacity: 0, y: -20, x: "-50%" }} onClick={() => setErr("")} title="Dismiss">
              <Icon name="alert" size={14} />
              {err}
            </motion.button>
          )}
        </AnimatePresence>

        <main className={`${s.thread} ${hasTurn ? "" : s.threadEmpty}`} ref={listRef}>
          {!hasTurn && !runParam && (
            <>
              <Constellation className={s.sky} />
              <motion.div className={s.hero} initial="hidden" animate="shown" variants={{ shown: { transition: { staggerChildren: 0.07 } } }}>
                <motion.div className={s.welcome} variants={rise}>
                  <h1>Ask your Salesforce data</h1>
                  <p>Customers, cases, orders, quotes and company policies. Each answer shows the queries and rows it was built from.</p>
                </motion.div>
                <div className={s.ideas}>
                  {IDEAS.map(([name, text]) => (
                    <motion.button key={name} variants={rise} whileHover={{ x: 6 }} onClick={() => setInput(text)}>
                      <b>{name}</b>
                      <span>{text}</span>
                      <strong>↗</strong>
                    </motion.button>
                  ))}
                </div>
                <motion.div variants={rise}><Link className={s.explore} href="/eval">See how well it does on 8,560 benchmark tasks →</Link></motion.div>
              </motion.div>
            </>
          )}
          <Thread key={runParam} session={session} list={listRef} onSources={openSources} onRetry={(r) => void send(r.query)} />
        </main>

        <Composer
          value={input} onChange={setInput} ready={!live} canSend={!!input.trim() && (!runParam || !!first || !!session.failedQuery)}
          running={!!live} stopping={session.stopping} placeholder={first ? "Ask a follow-up…" : `Ask about ${org.toUpperCase()} data…`}
          models={models} model={model} onModel={choose} onSend={() => void send()} onStop={session.stop}
        />
      </section>

      {panelOpen && (
        <Panel
          tab={tab} onTab={setTab} onClose={() => setPanelOpen(false)}
          trace={project && last?.trace_id ? `${project}/traces/${last.trace_id}` : null}
          tabs={[
            {
              id: "sources", label: "Sources",
              body: (
                <Sources
                  sources={sources} focus={focus} onFocus={setFocus} live={!!live}
                  empty={!shownRun ? "Ask a question to see which queries and calculations its answer is built from."
                    : records ? "This answer did not read any data." : "This conversation used an agent that does not record its sources. Open the full log to see its queries."}
                />
              ),
            },
            { id: "data", label: "Browse data", body: <Db orgType={org} /> },
          ]}
        />
      )}
    </div>
  );
}

const rise = { hidden: { opacity: 0, y: 22 }, shown: { opacity: 1, y: 0 } };
