"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AGENT_LABEL, AGENTS, agentLabel, envStatus, getBatches, listTasks, SPLIT_LABEL, SPLITS, startBatch,
  type Batch, type Batches, type BatchTask, type EnvStatus, type Split, type TaskRow,
} from "@/lib/api";
import Icon from "../ui/Icon";
import { QuizTabs } from "../chat/Questions";
import ModelPicker, { useModelChoice } from "../ui/ModelPicker";
import Sidebar from "../ui/Sidebar";
import { usePeople } from "../ui/people";
import s from "./Eval.module.css";
import cs from "../ui/Shell.module.css";

/* 评测页：一次评测 = 让模型把一组题各做一遍，再用每道题的单元测试判分。
 * 列表里每张卡片是一批，点开看每道题通过没有，可以和另一批逐题对比；点一道题到题目页看那次运行。
 * 地址栏 ?run=<tag>&vs=<tag>，刷新和后退都能回来。 */

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const kt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)));
const day = (t: string) => (t ? `${Number(t.slice(5, 7))}月${Number(t.slice(8, 10))}日 ${t.slice(11, 16)}` : "");
const short = (m: string) => m.split("/").pop() ?? m;
const errMsg = (e: unknown) => String(e instanceof Error ? e.message : e);
const splitName = (b: Batch) => (b.split ? SPLIT_LABEL[b.split] : "");
const setup = (b: Batch) => [agentLabel(b.agent), `${splitName(b)} ${b.sample ? `抽 ${b.total} 题` : `全部 ${b.total} 题`}`].filter(Boolean).join(" · ");
/** 场景：同一件事的几道变体题（题号下划线前一样）。SGC 算的是其中每道都通过的场景 */
const scenarios = (b: Batch) => {
  const m = new Map<string, boolean>();
  for (const [id, t] of Object.entries(b.tasks)) { const k = id.split("_")[0]; m.set(k, (m.get(k) ?? true) && t.passed); }
  return { n: m.size, ok: [...m.values()].filter(Boolean).length };
};
const passedOf = (b: Batch) => Object.values(b.tasks).filter(t => t.passed).length;

export default function Eval() {
  const { people, person, pick } = usePeople();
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

  const go = useCallback((q: Record<string, string>) => {
    const sp = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
    router.push(sp.size ? `${path}?${sp}` : path);
  }, [router, path]);

  useEffect(() => {
    getBatches().then(setData).catch(e => setErr(errMsg(e)));
    listTasks().then(d => setTasks(d.tasks)).catch(e => setErr(errMsg(e)));
    envStatus().then(setServers).catch(() => setServers([]));
  }, []);

  const batches = useMemo(() => data?.batches ?? [], [data]);
  const anyRunning = batches.some(b => b.status === "running");
  // 有在跑的批次就每 3 秒刷一次
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => getBatches().then(setData).catch(() => undefined), 3000);
    return () => clearInterval(t);
  }, [anyRunning]);

  const run = batches.find(b => b.tag === runTag);
  const cmp = batches.find(b => b.tag === cmpTag);
  const byId = useMemo(() => new Map(tasks.map(t => [t.task_id, t])), [tasks]);

  return (
    <div className={`${cs.app} ${sideOpen ? "" : cs.appCollapsed}`}>
      <Sidebar open={sideOpen} onToggle={() => setSideOpen(v => !v)} servers={servers}
        people={people} person={person} onPick={p => pick(p.email)} nav={<>
        <Link href="/"><Icon name="chat" size={16} />对话</Link>
        <Link href="/eval" className={cs.envOn}><Icon name="chart" size={16} />评测</Link>
      </>}>
        <div className={cs.history}>
          <div className={cs.historyTitle}><span>评测记录</span></div>
          {data && !batches.length && <div className={cs.historyEmpty}>还没有评测记录</div>}
          {batches.map(b => (
            <div key={b.tag} className={`${cs.historyItem} ${b.tag === runTag ? cs.historyActive : ""}`} onClick={() => go({ run: b.tag })} title={b.tag}>
              {b.status === "running" ? <i className={s.spin} /> : <Icon name="chart" size={15} className={cs.historyIcon} />}
              <span>{agentLabel(b.agent)} · {short(b.model)}</span>
              <small className={s.histScore}>{b.n ? pct(b.tgc) : "—"}</small>
            </div>
          ))}
        </div>
      </Sidebar>

      <section className={cs.main}>
        <header className={cs.header}>
          <QuizTabs on="batch" />
          <button className={s.crumbRoot} onClick={() => go({})}>全部批次</button>
          {run && <><Icon name="arrow" size={12} className={s.crumbSep} /><b className={s.crumb}>{short(run.model)} · {splitName(run)}</b></>}
          <span className={cs.grow} />
          <button className={s.newBtn} onClick={() => { go({}); setCreating(true); }}><Icon name="plus" size={14} />新评测</button>
        </header>

        <main className={s.main}>
          {err && <div className={s.err} onClick={() => setErr("")}>{err}</div>}
          {runTag && !run && data && <div className={s.err}>找不到评测记录 {runTag}</div>}
          {run ? (
            <RunDetail run={run} cmp={cmp} batches={batches} byId={byId} onCompare={vs => go({ run: run.tag, vs })} />
          ) : (
            <>
              {creating && data && (
                <NewBatch counts={data.splits}
                  picker={<ModelPicker models={models} value={model} onChange={choose} />}
                  onCancel={() => setCreating(false)}
                  onStart={async b => {
                    try {
                      await startBatch({ ...b, model });
                      setCreating(false);
                      getBatches().then(setData).catch(() => undefined);
                    } catch (e) { setErr(errMsg(e)); }
                  }} />
              )}
              <RunList batches={batches} loaded={!!data} onOpen={tag => go({ run: tag })} />
            </>
          )}
        </main>
      </section>
    </div>
  );
}

const byPassed = (b: Batch) => (x: string, y: string) => Number(b.tasks[y].passed) - Number(b.tasks[x].passed) || x.localeCompare(y);

/* ---------------------------------------------------------------- 评测记录列表 */

function RunList({ batches, loaded, onOpen }: { batches: Batch[]; loaded: boolean; onOpen: (tag: string) => void }) {
  if (loaded && !batches.length) {
    return (
      <div className={s.empty}>
        <b>还没有评测记录</b>
        <p>点右上角“新评测”，或者在 agent 目录下：</p>
        <pre>npm run eval -- --split dev --sample 15</pre>
      </div>
    );
  }
  return (
    <div className={s.cards}>
      {batches.map(b => (
        <button key={b.tag} className={s.card} onClick={() => onOpen(b.tag)}>
          <div className={s.cardHead}>
            <b>{agentLabel(b.agent)}</b><small className={s.cardModel}>{short(b.model)}</small>
            <span className={s.grow} />
            <small>{day(b.created_at)}</small>
          </div>
          <div className={s.score}>
            <span className={s.big}>{b.n ? pct(b.tgc) : "—"}</span>
            <small>TGC · {passedOf(b)}/{b.n} 题</small>
          </div>
          <div className={s.score2}>
            SGC <b>{b.n ? pct(b.sgc) : "—"}</b> · {scenarios(b).ok}/{scenarios(b).n} 场景
            {b.run_errors > 0 && <em className={s.warn}> · {b.run_errors} 题出错</em>}
          </div>
          {b.status === "done" ? <span className={s.meter}><i style={{ width: `${b.tgc * 100}%` }} /></span> : (
            <span className={s.progress}>
              <span className={s.meter}><i className={s.meterRun} style={{ width: `${(b.n / (b.total || 1)) * 100}%` }} /></span>
              <small>{b.status === "running" ? <><i className={s.spin} />进行中</> : "已中断"} {b.n}/{b.total}</small>
            </span>
          )}
          <div className={s.cardFoot}>{splitName(b)} · {b.sample ? `抽样 ${b.total} 题` : `全部 ${b.total} 题`}</div>
        </button>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- 一条评测记录 */

type Filter = "all" | "pass" | "fail" | "better" | "worse";

function RunDetail({ run, cmp, batches, byId, onCompare }: {
  run: Batch; cmp?: Batch; batches: Batch[]; byId: Map<string, TaskRow>; onCompare: (tag: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [level, setLevel] = useState<string | null>(null);   // 点难度只看这一档
  useEffect(() => setFilter("all"), [cmp?.tag]);

  // 能对比的：和这条记录有共同题目的其他记录，共同题多的在前
  const peers = useMemo(() => batches.filter(b => b.tag !== run.tag).map(b => ({
    b, both: Object.keys(run.tasks).filter(id => b.tasks[id]).length,
  })).filter(x => x.both > 0).sort((x, y) => y.both - x.both), [batches, run]);

  const ids = useMemo(() => Object.keys(run.tasks), [run]);
  const diff = useMemo(() => {
    if (!cmp) return null;
    const both = ids.filter(id => cmp.tasks[id]);
    return {
      both: both.length,
      mine: both.filter(id => run.tasks[id].passed).length,
      theirs: both.filter(id => cmp.tasks[id].passed).length,
      better: both.filter(id => run.tasks[id].passed && !cmp.tasks[id].passed).length,
      worse: both.filter(id => !run.tasks[id].passed && cmp.tasks[id].passed).length,
    };
  }, [cmp, run, ids]);

  const rows = ids.filter(id => {
    const a = run.tasks[id], b = cmp?.tasks[id];
    if (level && String(byId.get(id)?.difficulty) !== level) return false;
    if (filter === "pass") return a.passed;
    if (filter === "fail") return !a.passed;
    if (filter === "better") return !!b && a.passed && !b.passed;
    if (filter === "worse") return !!b && !a.passed && b.passed;
    return true;
  }).sort(byPassed(run));
  const passed = ids.filter(id => run.tasks[id].passed).length;

  const filters: [Filter, string][] = [["all", `全部 ${ids.length}`], ["pass", `通过 ${passed}`], ["fail", `没通过 ${ids.length - passed}`]];
  if (diff) filters.push(["better", `多对 ${diff.better}`], ["worse", `多错 ${diff.worse}`]);
  const diffs = Object.entries(run.by_difficulty);

  return (
    <>
      <section className={s.head}>
        <div>
          <h1>{agentLabel(run.agent)} <small className={s.h1Model}>{short(run.model)}</small></h1>
          <p className={s.sub}>{setup(run)} · {day(run.created_at)}{run.status === "running" && <> · 进行中 {run.n}/{run.total}</>}
            {run.status === "stopped" && <> · 已中断 {run.n}/{run.total}</>}<code>{run.tag}</code></p>
        </div>
        <label className={s.cmpPick}>
          <span>对比</span>
          <select value={cmp?.tag ?? ""} onChange={e => onCompare(e.target.value)}>
            <option value="">不对比</option>
            {peers.map(({ b }) => (
              <option key={b.tag} value={b.tag}>{setup(b)} · {short(b.model)} · {pct(b.tgc)} · {day(b.created_at)}</option>
            ))}
          </select>
        </label>
      </section>

      <section className={s.stats}>
        <Stat k="TGC" v={<>{pct(run.tgc)}<small> {passed}/{ids.length} 题</small></>} />
        <Stat k="SGC" v={<>{pct(run.sgc)}<small> {scenarios(run).ok}/{scenarios(run).n} 场景</small></>} />
        <Stat k="测试通过率" v={pct(run.check_rate)} />
        <Stat k="交卷率" v={pct(run.completed_rate)} />
        <Stat k="平均步数" v={run.avg_steps} />
        <Stat k="平均输入 token" v={kt(run.avg_prompt)} />
        <Stat k="平均耗时" v={<>{run.avg_seconds}<small> s</small></>} />
        {run.cost != null && run.cost > 0 && <Stat k="费用" v={`$${run.cost.toFixed(2)}`} />}
        {diffs.map(([d, b]) => <Stat key={d} k={`难度 ${d}`} v={<>{pct(b.tgc)}<small> {b.n} 题</small></>}
          on={level === d} onClick={() => setLevel(l => (l === d ? null : d))} />)}
      </section>

      {cmp && diff && (
        <section className={s.diff}>
          <span>对比 <b>{agentLabel(cmp.agent)}</b> <small>{short(cmp.model)} · {setup(cmp)}</small></span>
          <span className={s.diffNums}>
            共同 {diff.both} 题 · TGC {pct(diff.theirs / (diff.both || 1))} → <b>{pct(diff.mine / (diff.both || 1))}</b>
            <span className={s.better}>多对 {diff.better}</span>
            <span className={s.worse}>多错 {diff.worse}</span>
          </span>
        </section>
      )}

      <div className={s.seg}>
        {filters.map(([k, l]) => <button key={k} className={filter === k ? s.segOn : ""} onClick={() => setFilter(k)}>{l}</button>)}
        {cmp && <span className={s.legend}>左边这次，右边对比</span>}
      </div>

      <ul className={s.list}>
        {rows.map(id => {
          const t = byId.get(id), a = run.tasks[id], b = cmp?.tasks[id];
          return (
            <li key={id} className={s.row}>
              <Link className={s.item} href={`/eval?run=${a.run_id}`}>
                <Verdict r={a} />
                <span className={s.itemText}>
                  <span className={s.promptText}>{t?.instruction ?? id}</span>
                  <span className={s.itemSub}>
                    {t?.difficulty != null && <span>难度 {t.difficulty}</span>}
                    {t?.apps.length ? <span>{t.apps.join("、")}</span> : null}
                    <span>{a.steps} 步</span>
                    {!a.completed && <em className={s.warn}>没交卷</em>}
                    <code>{id}</code>
                  </span>
                </span>
                <Icon name="arrow" size={13} className={s.chev} />
              </Link>
              {cmp && (b ? <Link className={s.cmpLink} href={`/eval?run=${b.run_id}`}><Verdict r={b} dim /></Link>
                : <span className={s.cmpLink}><Verdict dim /></span>)}
            </li>
          );
        })}
        {!rows.length && <li className={s.none}>没有符合的题</li>}
      </ul>
    </>
  );
}

/* ---------------------------------------------------------------- 新评测 */

function NewBatch({ counts, picker, onStart, onCancel }: {
  counts: Record<Split, number>; picker: ReactNode;
  onStart: (b: { split: Split; sample: number; agent: string }) => Promise<void>; onCancel: () => void;
}) {
  const [split, setSplit] = useState<Split>("dev");
  const [agent, setAgent] = useState<string>(AGENTS[0]);
  const [size, setSize] = useState("15");
  const [busy, setBusy] = useState(false);
  const sizes: [string, string][] = [["15", "15 题"], ["30", "30 题"], ["0", `全部 ${counts[split] ?? 0} 题`]];
  return (
    <section className={s.newBox}>
      <div className={s.newRow}><span>模型</span>{picker}</div>
      <div className={s.newRow}>
        <span>Agent</span>
        <div className={s.seg}>
          {AGENTS.map(k => <button key={k} className={agent === k ? s.segOn : ""} onClick={() => setAgent(k)}>{AGENT_LABEL[k]}</button>)}
        </div>
      </div>
      <div className={s.newRow}>
        <span>划分</span>
        <div className={s.seg}>
          {SPLITS.map(k => <button key={k} className={split === k ? s.segOn : ""} onClick={() => setSplit(k)}>{SPLIT_LABEL[k]} {counts[k] ?? 0}</button>)}
        </div>
      </div>
      <div className={s.newRow}>
        <span>题目</span>
        <div className={s.seg}>
          {sizes.map(([k, l]) => <button key={k} className={size === k ? s.segOn : ""} onClick={() => setSize(k)}>{l}</button>)}
        </div>
      </div>
      <div className={s.newFoot}>
        <span className={s.grow} />
        <button className={s.ghostBtn} onClick={onCancel}>取消</button>
        <button className={s.newBtn} disabled={busy} onClick={async () => {
          setBusy(true);
          await onStart({ split, sample: Number(size), agent });
          setBusy(false);
        }}>{busy ? "开始中…" : "开始"}</button>
      </div>
    </section>
  );
}

function Stat({ k, v, on, onClick }: { k: string; v: ReactNode; on?: boolean; onClick?: () => void }) {
  if (onClick) return <button className={`${s.stat} ${s.statBtn} ${on ? s.statOn : ""}`} onClick={onClick}><small>{k}</small><b>{v}</b></button>;
  return <div className={s.stat}><small>{k}</small><b>{v}</b></div>;
}

function Verdict({ r, dim = false }: { r?: BatchTask; dim?: boolean }) {
  if (!r) return <span className={`${s.verdict} ${s.vNone}`}>—</span>;
  const cls = r.passed ? s.vOk : r.error ? s.vErr : s.vBad;
  return (
    <span className={`${s.verdict} ${cls} ${dim ? s.vDim : ""}`}>
      {r.passed ? "对" : r.error ? "出错" : "错"}<small>{r.checks}</small>
    </span>
  );
}
