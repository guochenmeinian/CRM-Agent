"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { getObs, listRecent, ORG_TYPES, type OrgType, type RunRecord, type RunSummary } from "@/lib/api";
import { sourcesOf } from "@/lib/sources";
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
  ["服务工单", "按状态统计高优先级工单，画成柱状图，并给出总数。"],
  ["通话记录", "找一条有通话记录的线索，总结客户的预算和时间安排。"],
  ["报价单", "列出待审核报价单中明细总额最高的 3 张。"],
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
  const busy = new Map(running.map((j) => [j.key, j.stopping ? "停止中" : j.replaying ? "同步中" : "运行中"]));
  const saved = threadsOf(recent, true);
  // A new conversation is not saved until its first answer, so it is listed from its job.
  const chats = [
    ...running.filter((j) => !saved.some((r) => (r.thread || r.run_id) === j.key)).map((j) => ({ run_id: j.key, thread: j.key, query: j.live.query })).reverse(),
    ...saved,
  ];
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
          <History
            title="对话记录" empty="暂无对话" icon="chat"
            items={chats} busy={busy}
            active={first ? first.thread || first.run_id : runParam}
            label={(r) => r.query}
            onOpen={go}
            onDeleted={(ids) => {
              if (first && ids.includes(first.thread || first.run_id)) newChat();
              refresh();
            }}
            onError={(e) => setErr(errMsg(e))}
            add={<button onClick={newChat} title="新对话 (⌘K)" aria-label="新对话"><Icon name="plus" size={14} /></button>}
          />
        </div>
      </Sidebar>

      <section className={sh.main}>
        <header className={sh.header}>
          {live && <span className={s.agentTag} role="status">{session.job?.replaying ? "同步中…" : live.runId ? "运行中" : "连接中…"}</span>}
          {first && <span className={s.agentTag}>{first.org_type.toUpperCase()} 数据 · {harnessLabel(first.harness)}</span>}
          {!first && !live && (
            <Segmented label="数据范围" value={orgChoice} onChange={setOrg} options={ORG_TYPES.map((o) => [o, `${o.toUpperCase()} 数据`] as const)} />
          )}
          <span className={sh.grow} />
          <button className={`${sh.iconBtn} ${panelOpen ? sh.iconOn : ""}`} onClick={() => setPanelOpen((v) => !v)} aria-label="来源与数据" title="来源与数据">
            <Icon name="layers" size={16} />
          </button>
        </header>
        <AnimatePresence>
          {err && (
            <motion.button className={s.toast} initial={{ opacity: 0, y: -20, x: "-50%" }} animate={{ opacity: 1, y: 0, x: "-50%" }} exit={{ opacity: 0, y: -20, x: "-50%" }} onClick={() => setErr("")} title="关闭">
              <Icon name="alert" size={14} />
              {err}
            </motion.button>
          )}
        </AnimatePresence>

        <main className={`${s.thread} ${hasTurn ? "" : s.threadEmpty}`} ref={listRef}>
          {!hasTurn && !runParam && (
            <>
              <motion.div className={s.hero} initial="hidden" animate="shown" variants={{ shown: { transition: { staggerChildren: 0.07 } } }}>
                <motion.div className={s.welcome} variants={rise}>
                  <h1>问问你的 CRM 数据</h1>
                  <p>客户、工单、订单、报价和公司政策都能查。每个回答都附上查询语句和原始数据。</p>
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
                <motion.div variants={rise}><Link className={s.explore} href="/eval">查看评测表现 →</Link></motion.div>
              </motion.div>
            </>
          )}
          <Thread key={runParam} session={session} list={listRef} onSources={openSources} onRetry={(r) => void send(r.query)} />
        </main>

        <Composer
          value={input} onChange={setInput} ready={!live} canSend={!!input.trim() && (!runParam || !!first || !!session.failedQuery)}
          running={!!live} stopping={session.stopping} placeholder={first ? "继续追问…" : `询问 ${org.toUpperCase()} 数据…`}
          models={models} model={model} onModel={choose} onSend={() => void send()} onStop={session.stop}
        />
      </section>

      {panelOpen && (
        <Panel
          tab={tab} onTab={setTab} onClose={() => setPanelOpen(false)}
          trace={project && last?.trace_id ? `${project}/traces/${last.trace_id}` : null}
          tabs={[
            {
              id: "sources", label: "来源",
              body: (
                <Sources
                  sources={sources} focus={focus} onFocus={setFocus} live={!!live}
                  empty={!shownRun ? "提问后，这里会显示回答用到的查询和计算。"
                    : records ? "这个回答没有读取数据。" : "这个 Agent 不记录来源，可在“模型看到的全部内容”里查看查询。"}
                />
              ),
            },
            { id: "data", label: "数据", body: <Db orgType={org} /> },
          ]}
        />
      )}
    </div>
  );
}

const rise = { hidden: { opacity: 0, y: 22 }, shown: { opacity: 1, y: 0 } };
