"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { getObs, listTasks, SPLIT_LABEL, type Batch, type TaskRow } from "@/lib/api";
import { quoteConflict } from "@/lib/quoteAudit";
import { errMsg } from "../chat/useSession";
import { harnessLabel } from "../ui/HarnessPicker";
import Icon from "../ui/Icon";
import { Count, Segmented } from "../ui/Motion";
import EvalSidebar, { active, day, EvalTabs, pct, setName, useBatches } from "./EvalSidebar";
import { Mark } from "./Library";
import Matrix from "./Matrix";
import TaskDrawer from "./TaskDrawer";
import { change, type Change } from "./compare";
import s from "./Eval.module.css";
import cs from "../ui/Shell.module.css";

const short = (m: string) => m.split("/").pop() ?? m;
const kt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)));
const nameOf = (b: Batch) => `${harnessLabel(b.harness)} · ${short(b.model)}`;
const about = (b: Batch) =>
  [setName(b), SPLIT_LABEL[b.split], `${b.total} tasks`, b.eval_mode === "aided" ? "with hints" : "no hints", b.privacy_aware_prompt ? "privacy reminder" : ""].filter(Boolean).join(" · ");

export default function Eval() {
  const params = useSearchParams();
  const router = useRouter();
  const runTag = params.get("run") ?? "";
  const cmpTag = params.get("vs") ?? "";
  const taskId = params.get("task") ?? "";
  const [err, setErr] = useState("");
  const [sideOpen, setSideOpen] = useState(true);
  const { data } = useBatches((e) => setErr(errMsg(e)));
  const batches = useMemo(() => data?.batches ?? [], [data]);
  const run = batches.find((b) => b.tag === runTag);
  const cmp = batches.find((b) => b.tag === cmpTag);

  useEffect(() => { if (window.innerWidth <= 900) setSideOpen(false); }, []);

  const [tasks, setTasks] = useState<Map<string, TaskRow>>(new Map());
  const split = run?.split;
  useEffect(() => {
    if (split) listTasks(split).then((rows) => setTasks(new Map(rows.map((t) => [t.id, t])))).catch((e) => setErr(errMsg(e)));
  }, [split]);

  const go = useCallback((q: { run?: string; vs?: string; task?: string }, replace = false) => {
    const sp = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
    router[replace ? "replace" : "push"](sp.size ? `/eval/batch?${sp}` : "/eval/batch", { scroll: false });
  }, [router]);

  return (
    <div className={`${cs.app} ${sideOpen ? "" : cs.appCollapsed}`}>
      <EvalSidebar open={sideOpen} onToggle={() => setSideOpen((v) => !v)} batches={batches} batch={runTag} onError={(e) => setErr(errMsg(e))} />
      <section className={cs.main}>
        <header className={cs.header}>
          {runTag ? <button className={s.back} onClick={() => go({})}><Icon name="arrow" size={13} />All results</button> : <EvalTabs on="results" />}
          <span className={cs.grow} />
          <button className={s.newBtn} onClick={() => router.push("/eval")}><Icon name="plus" size={14} />New run</button>
        </header>
        <main className={s.main}>
          {err && <button className={s.err} onClick={() => setErr("")}>{err}</button>}
          {runTag && !run && data && <div className={s.err}>This run no longer exists.</div>}
          {run ? (
            <RunDetail key={run.tag} run={run} cmp={cmp} batches={batches} tasks={tasks} taskId={taskId}
              onCompare={(vs) => go({ run: run.tag, vs }, true)} onTask={(task) => go({ run: run.tag, vs: cmp?.tag, task }, true)} />
          ) : !runTag && <RunList batches={batches} loaded={!!data} onOpen={(tag) => go({ run: tag })} onNew={() => router.push("/eval")} />}
        </main>
      </section>
    </div>
  );
}

function RunList({ batches, loaded, onOpen, onNew }: { batches: Batch[]; loaded: boolean; onOpen: (tag: string) => void; onNew: () => void }) {
  if (loaded && !batches.length) {
    return (
      <div className={s.empty}>
        <b>No results yet</b>
        <p>Run a set of tasks to see where the agent is right and where it fails. The quick check has 60 tasks.</p>
        <button className={s.newBtn} onClick={onNew}>Choose tasks</button>
        <p>Or start it from the command line:</p>
        <pre>make eval60 DOCKER=1</pre>
      </div>
    );
  }
  return (
    <div className={s.cards}>
      {batches.map((b, i) => (
        <motion.button key={b.tag} className={s.card} onClick={() => onOpen(b.tag)}
          initial={{ opacity: 0, y: 26 }} animate={{ opacity: 1, y: 0 }} whileHover={{ y: -4 }} transition={{ type: "spring", stiffness: 300, damping: 26, delay: Math.min(0.4, i * 0.05) }}>
          <div className={s.cardHead}>
            <b>{harnessLabel(b.harness)}</b>
            <span className={s.grow} />
            <small>{day(b.created_at)}</small>
          </div>
          <div className={s.score}>
            <span className={s.big}>{b.n ? <Count value={b.score} format={pct} /> : "—"}</span>
            <small>{active(b) ? `${b.n} of ${b.total} done` : b.status === "done" ? `average score, ${b.n} tasks` : `${b.status === "failed" ? "failed" : "stopped"} after ${b.n} of ${b.total}`}</small>
            {active(b) && <i className={s.spin} />}
          </div>
          <Strip b={b} />
          <div className={s.cardFoot}>{short(b.model)} · {about(b)}</div>
        </motion.button>
      ))}
    </div>
  );
}

/** Share of correct, partly correct, wrong and open tasks. */
function Strip({ b }: { b: Batch }) {
  const all = Object.values(b.tasks);
  const parts = [
    ["Correct", s.cOk, all.filter((t) => t.score >= 1).length],
    ["Partly correct", s.cPart, all.filter((t) => t.score > 0 && t.score < 1).length],
    ["Wrong", s.cBad, all.filter((t) => t.score === 0).length],
    ["Open", s.cOpen, Math.max(0, b.total - all.length)],
  ] as const;
  return (
    <span className={s.strip} role="img" aria-label={parts.map(([k, , n]) => `${k} ${n}`).join(", ")}>
      {parts.map(([k, cls, n]) => n > 0 && <motion.i key={k} className={cls} initial={{ flexGrow: 0 }} animate={{ flexGrow: n }} transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }} />)}
    </span>
  );
}

type Filter = "all" | "right" | "part" | "wrong" | Change;

function RunDetail({ run, cmp, batches, tasks, taskId, onCompare, onTask }: {
  run: Batch; cmp?: Batch; batches: Batch[]; tasks: Map<string, TaskRow>; taskId: string;
  onCompare: (tag: string) => void; onTask: (id: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [category, setCategory] = useState("");
  const [signal, setSignal] = useState("");
  const [project, setProject] = useState<string | null>(null);
  useEffect(() => { getObs().then((o) => setProject(o.project)).catch(() => undefined); }, []);
  useEffect(() => { if (!cmp) setFilter((f) => (f === "better" || f === "worse" ? "all" : f)); }, [cmp]);

  const ids = useMemo(() => Object.keys(run.tasks), [run]);
  const peers = batches
    .filter((b) => b.tag !== run.tag)
    .map((b) => ({ b, both: ids.filter((id) => b.tasks[id]).length }))
    .filter((x) => x.both > 0)
    .sort((x, y) => y.both - x.both);
  const shared = cmp ? ids.filter((id) => cmp.tasks[id]) : [];
  const mean = (b: Batch) => shared.reduce((a, id) => a + b.tasks[id].score, 0) / Math.max(1, shared.length);
  // Totals can only be compared when both runs cover the same tasks.
  const same = cmp && shared.length === ids.length && shared.length === cmp.n ? cmp : undefined;

  const passes = (id: string, f: Filter) => {
    const { score } = run.tasks[id];
    if (f === "all") return true;
    if (f === "right") return score >= 1;
    if (f === "part") return score > 0 && score < 1;
    if (f === "wrong") return score === 0;
    return change(run.tasks[id], cmp?.tasks[id]) === f;
  };
  const scope = ids.filter((id) => (!category || run.tasks[id].task === category) && (!signal || run.tasks[id].signals?.includes(signal)));
  const count = (f: Filter) => scope.filter((id) => passes(id, f)).length;
  // Problems first: that is what one opens a run for.
  const rows = scope.filter((id) => passes(id, filter)).sort((a, b) => run.tasks[a].score - run.tasks[b].score || a.localeCompare(b));
  const signals = new Map<string, number>();
  for (const id of ids) for (const k of run.tasks[id].signals ?? []) signals.set(k, (signals.get(k) ?? 0) + 1);
  const filters: [Filter, string][] = [["all", "All"], ["wrong", "Wrong"], ["part", "Partly correct"], ["right", "Correct"], ...(cmp ? [["better", "Improved"], ["worse", "Got worse"]] as [Filter, string][] : [])];

  return (
    <>
      <section className={s.head}>
        <div>
          <h1>{nameOf(run)}</h1>
          <p className={s.sub}>{about(run)} · {day(run.created_at)}</p>
        </div>
        {peers.length > 0 && (
          <label className={s.cmpPick}>
            <span>Compare with</span>
            <select value={cmp?.tag ?? ""} onChange={(e) => onCompare(e.target.value)}>
              <option value="">Nothing</option>
              {peers.map(({ b, both }) => <option key={b.tag} value={b.tag}>{nameOf(b)} · {pct(b.score)} · {both} shared tasks · {day(b.created_at)}</option>)}
            </select>
          </label>
        )}
      </section>

      {active(run) && (
        <div className={s.live}>
          <i className={s.spin} />
          <span>{run.status === "queued" ? "Waiting to start" : `${run.n} of ${run.total} tasks done`}</span>
          <span className={s.meter}><motion.i animate={{ width: `${(run.n / (run.total || 1)) * 100}%` }} /></span>
        </div>
      )}

      <AnimatePresence initial={false}>
        {cmp && (
          <motion.div className={s.versus} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            <p>
              On {shared.length} shared tasks: <b>{pct(mean(run))}</b> here, <b>{pct(mean(cmp))}</b> for {nameOf(cmp)}.
              {" "}<button onClick={() => setFilter("better")}>{shared.filter((id) => change(run.tasks[id], cmp.tasks[id]) === "better").length} improved</button>,
              {" "}<button onClick={() => setFilter("worse")}>{shared.filter((id) => change(run.tasks[id], cmp.tasks[id]) === "worse").length} got worse</button>.
              {!same && " The runs cover different tasks, so the totals below are not compared."}
            </p>
          </motion.div>
        )}
      </AnimatePresence>

      <section className={s.stats}>
        <Stat k="Average score" v={run.score} old={same?.score} f={pct} good="up" big />
        {run.business_score != null && <Stat k="Business tasks" v={run.business_score} old={same?.business_score} f={pct} good="up" />}
        {run.confidentiality_score != null && <Stat k="Refuses private data" v={run.confidentiality_score} old={same?.confidentiality_score} f={pct} good="up" />}
        <Stat k="Gave an answer" v={run.completed_rate} old={same?.completed_rate} f={pct} good="up" />
        <Stat k="Failed queries" v={run.query_error_rate} old={same?.query_error_rate} f={pct} good="down" />
        <Stat k="Steps per task" v={run.avg_steps} old={same?.avg_steps} f={(v) => v.toFixed(1)} good="down" />
        <Stat k="Seconds per task" v={run.avg_seconds} old={same?.avg_seconds} f={(v) => v.toFixed(1)} good="down" />
        <Stat k="Prompt tokens per task" v={run.avg_prompt} old={same?.avg_prompt} f={kt} good="down" />
        {!!run.cost && <Stat k="Cost" v={run.cost} old={same?.cost} f={(v) => `$${v.toFixed(2)}`} good="down" />}
      </section>

      <Matrix run={run} cmp={cmp} tasks={tasks} shown={(id) => (!signal || !!run.tasks[id].signals?.includes(signal)) && passes(id, filter)}
        category={category} onCategory={(c) => setCategory(c === category ? "" : c)} onTask={onTask} />

      <div className={s.filters}>
        <Segmented label="Result" value={filter} onChange={setFilter} options={filters.map(([k, text]) => [k, `${text} ${count(k)}`] as const)} />
        {signals.size > 0 && (
          <select className="control" aria-label="Possible cause" value={signal} onChange={(e) => setSignal(e.target.value)} title="Detected automatically. Open the task to confirm the cause.">
            <option value="">Any possible cause</option>
            {[...signals].map(([name, n]) => <option key={name} value={name}>{name} ({n})</option>)}
          </select>
        )}
        {category && <button className={s.clear} onClick={() => setCategory("")}>{category.replaceAll("_", " ")} <Icon name="x" size={11} /></button>}
      </div>
      <ul className={s.list}>
        {rows.slice(0, 300).map((id) => {
          const a = run.tasks[id];
          const other = cmp?.tasks[id];
          const moved = change(a, other);
          return (
            <li key={id}>
              <button className={s.item} onClick={() => onTask(id)}>
                {cmp && <><Mark score={other?.score} error={other?.error} dim /><Icon name="arrow" size={11} className={s.chev} /></>}
                <Mark score={a.score} error={a.error} />
                <span className={s.itemText}>
                  <span className={s.promptText}>{tasks.get(id)?.query ?? id}</span>
                  <span className={s.itemSub}>
                    <span>{a.task.replaceAll("_", " ")}</span>
                    <span>{a.steps} {a.steps === 1 ? "step" : "steps"}</span>
                    {moved && <em className={moved === "better" ? s.up : s.down}>{moved === "better" ? "Improved" : "Got worse"}</em>}
                    {quoteConflict(id) && <em className={s.warn} title={quoteConflict(id)}>Expected answer is disputed</em>}
                    {a.signals?.map((k) => <em key={k} className={s.warn}>{k}</em>)}
                  </span>
                </span>
                <Icon name="arrow" size={13} className={s.chev} />
              </button>
            </li>
          );
        })}
        {!rows.length && <li className={s.none}>{ids.length ? "No task matches these filters." : "Results appear here as tasks finish."}</li>}
      </ul>
      {rows.length > 300 && <p className={s.count}>Showing the first 300 of {rows.length.toLocaleString()}. Use the filters to narrow the list.</p>}

      <AnimatePresence>
        {taskId && run.tasks[taskId] && (
          <TaskDrawer key="task" id={taskId} run={run} cmp={cmp} names={[nameOf(run), cmp ? nameOf(cmp) : ""]} query={tasks.get(taskId)?.query} project={project}
            order={rows} onTask={onTask} onClose={() => onTask("")} />
        )}
      </AnimatePresence>
    </>
  );
}

function Stat({ k, v, old, f, good, big }: { k: string; v: number; old?: number | null; f: (v: number) => string; good: "up" | "down"; big?: boolean }) {
  const diff = old == null ? 0 : v - old;
  const moved = old != null && f(v) !== f(old);
  let note: ReactNode = null;
  if (old != null) note = moved ? <em className={diff > 0 === (good === "up") ? s.up : s.down}>{diff > 0 ? "▲" : "▼"} from {f(old)}</em> : <em>no change</em>;
  return (
    <div className={`${s.stat} ${big ? s.statBig : ""}`}>
      <small>{k}</small>
      <b><Count value={v} format={f} /></b>
      {note}
    </div>
  );
}
