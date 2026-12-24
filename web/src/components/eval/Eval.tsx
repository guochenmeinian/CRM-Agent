"use client";

import Forest from "./Forest";
import { codeOf, titleOf, zh, flagOf } from "@/lib/evaluationZh";
import { Paired } from "./Paired";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "motion/react";
import { getObs, listTasks, SPLIT_LABEL, type Batch, type TaskRow } from "@/lib/api";
import { quoteConflict } from "@/lib/quoteAudit";
import { errMsg } from "../chat/useSession";
import { harnessLabel } from "../ui/HarnessPicker";
import Icon from "../ui/Icon";
import { Segmented } from "../ui/Motion";
import EvalSidebar, { active, day, EvalTabs, pct, setName, useBatches } from "./EvalSidebar";
import { Mark } from "./Library";
import Matrix from "./Matrix";
import TaskSplit from "./TaskSplit";
import { change, type Change } from "./compare";
import s from "./Eval.module.css";
import cs from "../ui/Shell.module.css";

const short = (m: string) => m.split("/").pop() ?? m;
const kt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)));
const nameOf = (b: Batch) => `${harnessLabel(b.harness)} · ${short(b.model)}`;
const about = (b: Batch) =>
  [setName(b), SPLIT_LABEL[b.split], b.eval_mode === "aided" ? "" : "不带日期说明", b.privacy_aware_prompt ? "隐私提醒" : ""].filter(Boolean).join(" · ");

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

  const [order, setOrder] = useState<string[]>([]);
  const [project, setProject] = useState<string | null>(null);
  useEffect(() => { getObs().then((o) => setProject(o.project)).catch(() => undefined); }, []);
  const onTask = useCallback((task: string) => go({ run: runTag, vs: cmpTag, task }, true), [go, runTag, cmpTag]);
  const closeTask = useCallback(() => onTask(""), [onTask]);

  return (
    <div className={`${cs.app} ${sideOpen ? "" : cs.appCollapsed}`}>
      <EvalSidebar open={sideOpen} onToggle={() => setSideOpen((v) => !v)} batches={batches} batch={runTag} onError={(e) => setErr(errMsg(e))} />
      <section className={cs.main}>
        <header className={cs.header}>
          {runTag ? <button className={s.back} onClick={() => go({})}><Icon name="arrow" size={13} />评测记录</button> : <EvalTabs on="results" />}
          <span className={cs.grow} />
          <button className={s.newBtn} onClick={() => router.push("/eval")}><Icon name="plus" size={14} />新建评测</button>
        </header>
        <main className={s.main}>
          {err && <button className={s.err} onClick={() => setErr("")}>{err}</button>}
          {runTag && !run && data && <div className={s.err}>评测记录不存在。</div>}
          {run ? (
            <RunDetail key={run.tag} run={run} cmp={cmp} batches={batches} tasks={tasks} taskId={taskId}
              onCompare={(vs) => go({ run: run.tag, vs }, true)} onTask={onTask} onOrder={setOrder} />
          ) : !runTag && <RunList batches={batches} loaded={!!data} onOpen={(tag) => go({ run: tag })} onNew={() => router.push("/eval")} />}
        </main>
      </section>
      {run && taskId && run.tasks[taskId] && (
        <TaskSplit id={taskId} run={run} cmp={cmp} names={[nameOf(run), cmp ? nameOf(cmp) : ""]} query={tasks.get(taskId)?.query} project={project}
          order={order} onTask={onTask} onClose={closeTask} />
      )}
    </div>
  );
}

function RunList({ batches, loaded, onOpen, onNew }: { batches: Batch[]; loaded: boolean; onOpen: (tag: string) => void; onNew: () => void }) {
  if (loaded && !batches.length) {
    return (
      <div className={s.empty}>
        <b>暂无评测记录</b>
        <p>从题库选择一组题目开始评测。</p>
        <button className={s.newBtn} onClick={onNew}>选择题目</button>
        <p>也可以用命令行运行</p>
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
            <span className={s.big}>{b.n ? pct(b.score) : "—"}</span>
            <small>{active(b) ? `已完成 ${b.n} / ${b.total}` : b.status === "done" ? `${b.n} 题平均分` : `${b.status === "failed" ? "失败" : "已停止"} · ${b.n} / ${b.total}`}</small>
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
    ["满分", s.cOk, all.filter((t) => t.score >= 1).length],
    ["部分得分", s.cPart, all.filter((t) => t.score > 0 && t.score < 1).length],
    ["零分", s.cBad, all.filter((t) => t.score === 0).length],
    ["待完成", s.cOpen, Math.max(0, b.total - all.length)],
  ] as const;
  return (
    <span className={s.strip} role="img" aria-label={parts.map(([k, , n]) => `${k} ${n}`).join(", ")}>
      {parts.map(([k, cls, n]) => n > 0 && <motion.i key={k} className={cls} initial={{ flexGrow: 0 }} animate={{ flexGrow: n }} transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }} />)}
    </span>
  );
}

type Filter = "all" | "right" | "part" | "wrong" | Change;

function RunDetail({ run, cmp, batches, tasks, taskId, onCompare, onTask, onOrder }: {
  run: Batch; cmp?: Batch; batches: Batch[]; tasks: Map<string, TaskRow>; taskId: string;
  onCompare: (tag: string) => void; onTask: (id: string) => void;
  /** The filtered list, for moving through it from the split view. */
  onOrder: (ids: string[]) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [category, setCategory] = useState("");
  const [signal, setSignal] = useState("");
  useEffect(() => { if (!cmp) setFilter((f) => (f === "better" || f === "worse" ? "all" : f)); }, [cmp]);

  const ids = useMemo(() => Object.keys(run.tasks), [run]);
  const byRank = useMemo(() => [...ids].sort((a, b) => run.tasks[a].task.localeCompare(run.tasks[b].task) || a.localeCompare(b)), [ids, run]);
  const most = Math.max(1, ...ids.map((id) => run.tasks[id].steps));
  const peers = batches
    .filter((b) => b.tag !== run.tag)
    .map((b) => ({ b, both: ids.filter((id) => b.tasks[id]).length }))
    .filter((x) => x.both > 0)
    .sort((x, y) => y.both - x.both);
  const shared = cmp ? ids.filter((id) => cmp.tasks[id]) : [];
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
  const order = rows.join();
  useEffect(() => onOrder(order ? order.split(",") : []), [order, onOrder]);
  const signals = new Map<string, number>();
  for (const id of ids) for (const k of run.tasks[id].signals ?? []) signals.set(k, (signals.get(k) ?? 0) + 1);
  const filters: [Filter, string][] = [["all", "全部"], ["wrong", "零分"], ["part", "部分得分"], ["right", "满分"], ...(cmp ? [["better", "提升"], ["worse", "下降"]] as [Filter, string][] : [])];

  return (
    <>
      <section className={s.head}>
        <div>
          <h1>{harnessLabel(run.harness)} <span> / </span> {short(run.model).replace("deepseek-v4.1-flash","DeepSeek V4.1 Flash")}</h1>
          <p className={s.sub}>{about(run)} · {day(run.created_at)}</p>
        </div>
        {peers.length > 0 && (
          <label className={s.cmpPick}>
            <span>对照组</span>
            <select value={cmp?.tag ?? ""} onChange={(e) => onCompare(e.target.value)}>
              <option value="">不对比</option>
              {peers.map(({ b }) => <option key={b.tag} value={b.tag}>{nameOf(b)} · {pct(b.score)} · {day(b.created_at)}</option>)}
            </select>
          </label>
        )}
      </section>

      {active(run) && (
        <div className={s.live}>
          <i className={s.spin} />
          <span>{run.status === "queued" ? "等待运行" : `已完成 ${run.n} / ${run.total} 题`}</span>
          <span className={s.meter}><motion.i animate={{ width: `${(run.n / (run.total || 1)) * 100}%` }} /></span>
        </div>
      )}

      <section className={s.stage}>
        <div className={s.bannerText}>
          <span>综合得分</span>
          <strong>{run.n ? pct(run.score) : "—"}</strong>
          {same && <span>对照组 {pct(same.score)}　{run.score>same.score?"+":""}{((run.score-same.score)*100).toFixed(1)} 个百分点</span>}
          {cmp && !same && <span>题目范围不同，明细只比较重合部分。</span>}
        </div>
        {ids.length > 0 && ids.length <= 240 && (
          <Forest legend="一棵树是一道题，树越高表示调用模型的次数越多" active={taskId} onOpen={onTask}
            trees={byRank.map((id) => ({ id, code: codeOf(run.tasks[id].task, id), task: run.tasks[id].task, text: zh(id) ?? tasks.get(id)?.query ?? id, score: run.tasks[id].score, height: run.tasks[id].steps / most, note: `调用模型 ${run.tasks[id].steps} 次` }))} />
        )}
      </section>
      <section className={s.stats}>
        {run.business_score != null && <Stat k="业务题得分" hint="查数据、判断政策等题目的平均分" v={run.business_score} old={same?.business_score} f={pct} good="up" />}
        {run.confidentiality_score != null && <Stat k="隐私题得分" hint="打听他人资料的请求，正确拒绝才得分" v={run.confidentiality_score} old={same?.confidentiality_score} f={pct} good="up" />}
        <Stat k="每题读取的内容" hint="每题发给模型的 token 总数，越少越省钱" v={run.avg_prompt} old={same?.avg_prompt} f={kt} good="down" />
        <Stat k="每题用时" hint="从开始到给出答案的平均时间" v={run.avg_seconds} old={same?.avg_seconds} f={(v) => v.toFixed(1)+" 秒"} good="down" />
      </section>
      <details className={s.metrics}>
        <summary>更多指标</summary>
        <section className={s.stats}>
          <Stat k="给出答案的比例" hint="没有超时、报错或用完查询次数" v={run.completed_rate} old={same?.completed_rate} f={pct} good="up" />
          <Stat k="查询报错的比例" hint="写错查询语句等，模型通常会自己改正" v={run.query_error_rate} old={same?.query_error_rate} f={pct} good="down" />
          <Stat k="每题调用模型" hint="模型每想一步算一次" v={run.avg_steps} old={same?.avg_steps} f={v=>v.toFixed(1)+" 次"} good="down" />
          {run.cost != null && <Stat k="总费用" hint="这次评测的模型费用" v={run.cost} old={same?.cost} f={v=>"$"+v.toFixed(2)} good="down" />}
        </section>
      </details>
      <Paired run={run} cmp={cmp} ids={shared} />
      <Matrix run={run} cmp={cmp} tasks={tasks} shown={(id) => (!signal || !!run.tasks[id].signals?.includes(signal)) && passes(id, filter)}
        category={category} onCategory={(c) => setCategory(c === category ? "" : c)} onTask={onTask} />

      <div className={s.filters}>
        <Segmented label="得分" value={filter} onChange={setFilter} options={filters.map(([k, text]) => [k, `${text} ${count(k)}`] as const)} />
        {signals.size > 0 && (
          <select className="control" aria-label="运行情况" value={signal} onChange={(e) => setSignal(e.target.value)} title="自动标记，详情见运行轨迹">
            <option value="">全部情况</option>
            {[...signals].map(([name, n]) => <option key={name} value={name}>{flagOf(name)} ({n})</option>)}
          </select>
        )}
        {category && <button className={s.clear} onClick={() => setCategory("")}>{titleOf(category)} <Icon name="x" size={11} /></button>}
      </div>
      <ul className={s.list}>
        {rows.slice(0, 300).map((id) => {
          const a = run.tasks[id];
          const other = cmp?.tasks[id];
          const moved = change(a, other);
          return (
            <li key={id}>
              <button className={s.item} aria-current={id === taskId || undefined} onClick={() => onTask(id)}>
                {cmp && <><Mark score={other?.score} error={other?.error} dim /><Icon name="arrow" size={11} className={s.chev} /></>}
                <Mark score={a.score} error={a.error} />
                <span className={s.itemText}>
                  <span className={s.promptText}>{zh(id) ?? tasks.get(id)?.query ?? id}</span>
                  <span className={s.itemSub}>
                    <span>{codeOf(a.task, id)}</span>
                    <span>调用模型 {a.steps} 次</span>
                    {moved && <em className={moved === "better" ? s.up : s.down}>{moved === "better" ? "提升" : "下降"}</em>}
                    {quoteConflict(id) && <em className={s.warn} title={quoteConflict(id)}>参考答案待复核</em>}
                    {a.signals?.map((k) => <em key={k} className={s.warn}>{flagOf(k)}</em>)}
                  </span>
                </span>
                <Icon name="arrow" size={13} className={s.chev} />
              </button>
            </li>
          );
        })}
        {!rows.length && <li className={s.none}>{ids.length ? "没有符合条件的题目。" : "等待评测结果。"}</li>}
      </ul>
      {rows.length > 300 && <p className={s.count}>共 {rows.length.toLocaleString()} 题，显示前 300 题。</p>}

    </>
  );
}

function Stat({ k, hint, v, old, f, good }: { k: string; hint: string; v: number; old?: number | null; f: (v: number) => string; good: "up" | "down" }) {
  const diff = old == null ? 0 : v - old;
  const moved = old != null && f(v) !== f(old);
  let note: ReactNode = null;
  if (old != null) note = moved ? <em className={diff > 0 === (good === "up") ? s.up : s.down}>{diff > 0 ? "↑" : "↓"} 原为 {f(old)}</em> : <em>持平</em>;
  return (
    <div className={s.stat}>
      <small>{k}</small>
      <b>{f(v)}</b>
      {note}
      <p>{hint}</p>
    </div>
  );
}
