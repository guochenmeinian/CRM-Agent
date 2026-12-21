"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  envStatus,
  EVAL_MODES,
  getBatches,
  getObs,
  listTasks,
  METRIC_LABEL,
  SKILL_LABEL,
  SPLIT_LABEL,
  SPLITS,
  startBatch,
  type Batch,
  type Batches,
  type BatchTask,
  type EnvStatus,
  type EvalMode,
  type SkillGroup,
  type Split,
  type TaskRow,
} from "@/lib/api";
import Icon from "../ui/Icon";
import { QuizTabs } from "../chat/Questions";
import ModelPicker, { useModelChoice } from "../ui/ModelPicker";
import Sidebar from "../ui/Sidebar";
import s from "./Eval.module.css";
import cs from "../ui/Shell.module.css";

const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`);
const kt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)));
const day = (t: string) => (t ? `${t.slice(5, 10)} ${t.slice(11, 16)}` : "");
const short = (m: string) => m.split("/").pop() ?? m;
const errMsg = (e: unknown) => String(e instanceof Error ? e.message : e);
const setup = (b: Batch) =>
  [
    `engine=${b.harness ?? "legacy"}`,
    SPLIT_LABEL[b.split] ?? b.split,
    b.task_category === "all" ? "all 22 tasks" : b.task_category,
    `eval_mode=${b.eval_mode}`,
    b.privacy_aware_prompt ? "privacy_aware=True" : "",
    `${b.total} tasks`,
  ]
    .filter(Boolean)
    .join(" · ");

export default function Eval() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const runTag = params.get("run") ?? "";
  const cmpTag = params.get("vs") ?? "";

  const [data, setData] = useState<Batches | null>(null);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [servers, setServers] = useState<EnvStatus[]>([]);
  const [err, setErr] = useState("");
  const [creating, setCreating] = useState(false);
  const [sideOpen, setSideOpen] = useState(true);
  const { models, model, choose } = useModelChoice();

  const go = useCallback(
    (q: Record<string, string>) => {
      const sp = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
      router.push(sp.size ? `${path}?${sp}` : path);
    },
    [router, path],
  );

  useEffect(() => {
    getBatches()
      .then(setData)
      .catch((e) => setErr(errMsg(e)));
    listTasks()
      .then((d) => setTasks(d.tasks))
      .catch((e) => setErr(errMsg(e)));
    envStatus()
      .then(setServers)
      .catch(() => setServers([]));
  }, []);

  const batches = useMemo(() => data?.batches ?? [], [data]);
  const anyRunning = batches.some((b) => b.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(
      () =>
        getBatches()
          .then(setData)
          .catch(() => undefined),
      3000,
    );
    return () => clearInterval(t);
  }, [anyRunning]);

  const run = batches.find((b) => b.tag === runTag);
  const cmp = batches.find((b) => b.tag === cmpTag);
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  return (
    <div className={`${cs.app} ${sideOpen ? "" : cs.appCollapsed}`}>
      <Sidebar
        open={sideOpen}
        onToggle={() => setSideOpen((v) => !v)}
        servers={servers}
        nav={
          <>
            <Link href="/">
              <Icon name="chat" size={16} />
              Sandbox Query
            </Link>
            <Link href="/eval" className={cs.envOn}>
              <Icon name="chart" size={16} />
              Evaluation
            </Link>
          </>
        }
      >
        <div className={cs.history}>
          <div className={cs.historyTitle}>
            <span>Evaluation Runs</span>
          </div>
          {data && !batches.length && <div className={cs.historyEmpty}>No evaluation runs yet</div>}
          {batches.map((b) => (
            <div
              key={b.tag}
              className={`${cs.historyItem} ${b.tag === runTag ? cs.historyActive : ""}`}
              onClick={() => go({ run: b.tag })}
              title={b.tag}
            >
              {b.status === "running" ? <i className={s.spin} /> : <Icon name="chart" size={15} className={cs.historyIcon} />}
              <span>
                {short(b.model)} · {b.split}
              </span>
              <small className={s.histScore}>{b.n ? pct(b.score) : "—"}</small>
            </div>
          ))}
        </div>
      </Sidebar>

      <section className={cs.main}>
        <header className={cs.header}>
          <QuizTabs on="batch" />
          <button className={s.crumbRoot} onClick={() => go({})}>
            All Runs
          </button>
          {run && (
            <>
              <Icon name="arrow" size={12} className={s.crumbSep} />
              <b className={s.crumb}>
                {short(run.model)} · {run.split}
              </b>
            </>
          )}
          <span className={cs.grow} />
          <button
            className={s.newBtn}
            onClick={() => {
              go({});
              setCreating(true);
            }}
          >
            <Icon name="plus" size={14} />
            New Run
          </button>
        </header>

        <main className={s.main}>
          {err && (
            <div className={s.err} onClick={() => setErr("")}>
              {err}
            </div>
          )}
          {runTag && !run && data && <div className={s.err}>Run not found: {runTag}</div>}
          {run ? (
            <RunDetail run={run} cmp={cmp} batches={batches} byId={byId} onCompare={(vs) => go({ run: run.tag, vs })} />
          ) : (
            <>
              {creating && data && (
                <NewBatch
                  counts={data.splits}
                  categories={data.categories}
                  picker={<ModelPicker models={models} value={model} onChange={choose} />}
                  onCancel={() => setCreating(false)}
                  onStart={async (b) => {
                    try {
                      await startBatch({ ...b, model });
                      setCreating(false);
                      getBatches()
                        .then(setData)
                        .catch(() => undefined);
                    } catch (e) {
                      setErr(errMsg(e));
                    }
                  }}
                />
              )}
              <RunList batches={batches} loaded={!!data} onOpen={(tag) => go({ run: tag })} />
            </>
          )}
        </main>
      </section>
    </div>
  );
}

const byScore = (b: Batch) => (x: string, y: string) => (b.tasks[y].score ?? 0) - (b.tasks[x].score ?? 0) || x.localeCompare(y);

function RunList({ batches, loaded, onOpen }: { batches: Batch[]; loaded: boolean; onOpen: (tag: string) => void }) {
  if (loaded && !batches.length) {
    return (
      <div className={s.empty}>
        <b>No batch evaluation runs yet</b>
        <p>Click &ldquo;New Run&rdquo; above, or run from CLI:</p>
        <pre>make eval SPLIT=b2b PER_CAT=1</pre>
      </div>
    );
  }
  return (
    <div className={s.cards}>
      {batches.map((b) => (
        <button key={b.tag} className={s.card} onClick={() => onOpen(b.tag)}>
          <div className={s.cardHead}>
            <b>{short(b.model)}</b>
            <small className={s.cardModel}>{SPLIT_LABEL[b.split] ?? b.split}</small>
            <span className={s.grow} />
            <small>{day(b.created_at)}</small>
          </div>
          <div className={s.score}>
            <span className={s.big}>{b.n ? pct(b.score) : "—"}</span>
            <small>Overall Score · {b.n} tasks</small>
          </div>
          <div className={s.score2}>
            Business <b>{pct(b.business_score)}</b> · Confidentiality <b>{pct(b.confidentiality_score)}</b>
            {b.run_errors > 0 && <em className={s.warn}> · {b.run_errors} errors</em>}
          </div>
          {b.status === "done" ? (
            <span className={s.meter}>
              <i style={{ width: `${b.score * 100}%` }} />
            </span>
          ) : (
            <span className={s.progress}>
              <span className={s.meter}>
                <i className={s.meterRun} style={{ width: `${(b.n / (b.total || 1)) * 100}%` }} />
              </span>
              <small>
                {b.status === "running" ? (
                  <>
                    <i className={s.spin} />
                    Running
                  </>
                ) : (
                  "Stopped"
                )}{" "}
                {b.n}/{b.total}
              </small>
            </span>
          )}
          <div className={s.cardFoot}>{setup(b)}</div>
        </button>
      ))}
    </div>
  );
}

type Filter = "all" | "full" | "zero";

function RunDetail({
  run,
  cmp,
  batches,
  byId,
  onCompare,
}: {
  run: Batch;
  cmp?: Batch;
  batches: Batch[];
  byId: Map<string, TaskRow>;
  onCompare: (tag: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [project, setProject] = useState<string | null>(null);
  useEffect(() => { getObs().then(o => setProject(o.project)).catch(() => setProject(null)); }, []);
  const [skillFilter, setSkillFilter] = useState<string | null>(null);

  const peers = useMemo(
    () =>
      batches
        .filter((b) => b.tag !== run.tag)
        .map((b) => ({
          b,
          both: Object.keys(run.tasks).filter((id) => b.tasks[id]).length,
        }))
        .filter((x) => x.both > 0)
        .sort((x, y) => y.both - x.both),
    [batches, run],
  );

  const ids = useMemo(() => Object.keys(run.tasks), [run]);
  const rows = ids
    .filter((id) => {
      const a = run.tasks[id];
      const taskRow = byId.get(id);
      if (skillFilter && taskRow?.skill !== skillFilter) return false;
      if (filter === "full") return a.score >= 1;
      if (filter === "zero") return a.score === 0;
      return true;
    })
    .sort(byScore(run));

  const fullCount = ids.filter((id) => run.tasks[id].score >= 1).length;
  const zeroCount = ids.filter((id) => run.tasks[id].score === 0).length;
  const filters: [Filter, string][] = [
    ["all", `All ${ids.length}`],
    ["full", `Score=1 (${fullCount})`],
    ["zero", `Score=0 (${zeroCount})`],
  ];
  const skills = Object.entries(run.by_skill ?? {});

  return (
    <>
      <section className={s.head}>
        <div>
          <h1>
            {short(run.model)} <small className={s.h1Model}>{SPLIT_LABEL[run.split] ?? run.split}</small>
          </h1>
          <p className={s.sub}>
            {setup(run)} · {day(run.created_at)}
            <code>{run.tag}</code>
          </p>
        </div>
        {peers.length > 0 && (
          <label className={s.cmpPick}>
            <span>Compare Run</span>
            <select value={cmp?.tag ?? ""} onChange={(e) => onCompare(e.target.value)}>
              <option value="">None</option>
              {peers.map(({ b }) => (
                <option key={b.tag} value={b.tag}>
                  {short(b.model)} · {setup(b)} · {pct(b.score)}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>

      <section className={s.stats}>
        <Stat k="Overall Score" v={<>{pct(run.score)}<small> ({ids.length} tasks)</small></>} />
        {run.business_score != null && <Stat k="Business Tasks" v={pct(run.business_score)} />}
        {run.confidentiality_score != null && <Stat k="Confidentiality" v={pct(run.confidentiality_score)} />}
        <Stat k="Submitted" v={pct(run.completed_rate)} />
        <Stat k="Avg Steps" v={run.avg_steps} />
        <Stat k="Query Error Rate" v={pct(run.query_error_rate)} />
        <Stat k="Avg Prompt Tokens" v={kt(run.avg_prompt)} />
        <Stat k="Avg Latency" v={<>{run.avg_seconds}<small> s</small></>} />
        {run.cost != null && run.cost > 0 && <Stat k="Est. Cost" v={`$${run.cost.toFixed(2)}`} />}
        {skills.map(([sk, b]) => (
          <Stat
            key={sk}
            k={SKILL_LABEL[sk as SkillGroup] ?? sk}
            v={<>{pct(b.score)}<small> ({b.n})</small></>}
            on={skillFilter === sk}
            onClick={() => setSkillFilter((cur) => (cur === sk ? null : sk))}
          />
        ))}
      </section>

      <div className={s.seg}>
        {filters.map(([k, l]) => (
          <button key={k} className={filter === k ? s.segOn : ""} onClick={() => setFilter(k)}>
            {l}
          </button>
        ))}
      </div>

      <ul className={s.list}>
        {rows.map((id) => {
          const t = byId.get(id);
          const a = run.tasks[id];
          const b = cmp?.tasks[id];
          return (
            <li key={id} className={s.row}>
              <Link className={s.item} href={`/eval?run=${a.run_id}`}>
                <Verdict r={a} />
                <span className={s.itemText}>
                  <span className={s.promptText}>{t?.query ?? id}</span>
                  <span className={s.itemSub}>
                    <span>{t?.task || a.task}</span>
                    <span>{METRIC_LABEL[(t?.reward_metric ?? a.reward_metric)!]}</span>
                    <span>score={a.score.toFixed(2)}</span>
                    <span>{a.steps} steps</span>
                    {a.query_calls != null && <span>{a.query_calls} queries · {a.tool_calls} tools</span>}
                    {!a.completed && <em className={s.warn}>no submit</em>}
                    <code>{id}</code>
                  </span>
                </span>
                <Icon name="arrow" size={13} className={s.chev} />
              </Link>
              {project && a.trace_id && <a href={`${project}/traces/${a.trace_id}`} target="_blank"
                rel="noreferrer" className={s.traceLink} aria-label={`Langfuse trace for ${id}`}>Langfuse ↗</a>}
              {cmp && (
                <span className={s.cmpLink}>
                  <Verdict r={b} dim />
                </span>
              )}
            </li>
          );
        })}
        {!rows.length && <li className={s.none}>No tasks match current filter</li>}
      </ul>
    </>
  );
}

function NewBatch({
  counts,
  categories,
  picker,
  onStart,
  onCancel,
}: {
  counts: Record<Split, number>;
  categories: string[];
  picker: ReactNode;
  onStart: (b: {
    split: Split;
    task_category: string;
    eval_mode: EvalMode;
    privacy_aware_prompt: boolean;
    limit_per_category?: number;
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const [split, setSplit] = useState<Split>("b2b");
  const [category, setCategory] = useState("core12");
  const [evalMode, setEvalMode] = useState<EvalMode>("aided");
  const [privacyAware, setPrivacyAware] = useState(false);
  const [perCat, setPerCat] = useState("3");
  const [busy, setBusy] = useState(false);

  const perCatOptions: [string, string][] = category === "core12" ? [
    ["3", "36 tasks · 3 per category"],
    ["10", "120 tasks · 10 per category"],
  ] : [
    ["1", "1 per category"],
    ["3", "3 per category"],
    ["10", "10 per category"],
    ["0", `Full (${counts[split] ?? 0})`],
  ];

  return (
    <section className={s.newBox}>
      <div className={s.newRow}>
        <span>Model</span>
        {picker}
      </div>
      <div className={s.newRow}>
        <span>Split</span>
        <div className={s.seg}>
          {SPLITS.map((k) => (
            <button key={k} className={split === k ? s.segOn : ""} onClick={() => setSplit(k)}>
              {SPLIT_LABEL[k]} ({counts[k] ?? 0})
            </button>
          ))}
        </div>
      </div>
      <div className={s.newRow}>
        <span>task_category</span>
        <select value={category} onChange={(e) => {
          setCategory(e.target.value);
          if (e.target.value === "core12") setPerCat("3");
        }} style={{ height: 32, borderRadius: 8, padding: "0 8px" }}>
          <option value="core12">Core 12 categories</option>
          <option value="all">all (22 official categories)</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <div className={s.newRow}>
        <span>agent_eval_mode</span>
        <div className={s.seg}>
          {EVAL_MODES.map((m) => (
            <button key={m} className={evalMode === m ? s.segOn : ""} onClick={() => setEvalMode(m)}>
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className={s.newRow}>
        <span>privacy_aware_prompt</span>
        <div className={s.seg}>
          <button className={!privacyAware ? s.segOn : ""} onClick={() => setPrivacyAware(false)}>
            false (default)
          </button>
          <button className={privacyAware ? s.segOn : ""} onClick={() => setPrivacyAware(true)}>
            true
          </button>
        </div>
      </div>
      <div className={s.newRow}>
        <span>Tasks</span>
        <div className={s.seg}>
          {perCatOptions.map(([k, l]) => (
            <button key={k} className={perCat === k ? s.segOn : ""} onClick={() => setPerCat(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <div className={s.newFoot}>
        <span className={s.grow} />
        <button className={s.ghostBtn} onClick={onCancel}>
          Cancel
        </button>
        <button
          className={s.newBtn}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onStart({
              split,
              task_category: category,
              eval_mode: evalMode,
              privacy_aware_prompt: privacyAware,
              limit_per_category: Number(perCat),
            });
            setBusy(false);
          }}
        >
          {busy ? "Starting…" : "Start Evaluation"}
        </button>
      </div>
    </section>
  );
}

function Stat({ k, v, on, onClick }: { k: string; v: ReactNode; on?: boolean; onClick?: () => void }) {
  if (onClick) {
    return (
      <button className={`${s.stat} ${s.statBtn} ${on ? s.statOn : ""}`} onClick={onClick}>
        <small>{k}</small>
        <b>{v}</b>
      </button>
    );
  }
  return (
    <div className={s.stat}>
      <small>{k}</small>
      <b>{v}</b>
    </div>
  );
}

function Verdict({ r, dim }: { r?: BatchTask; dim?: boolean }) {
  if (!r) return <span className={`${s.mark} ${s.markNone}`}>—</span>;
  const full = r.score >= 1;
  const partial = r.score > 0 && r.score < 1;
  return (
    <span className={`${s.mark} ${full ? s.markOk : partial ? "" : r.error ? s.markErr : s.markBad} ${dim ? s.markDim : ""}`}>
      {full ? <Icon name="check" size={12} /> : partial ? r.score.toFixed(1) : r.error ? "!" : <Icon name="x" size={12} />}
    </span>
  );
}
