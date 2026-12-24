import type { Batch } from "@/lib/api";
import { pct } from "./EvalSidebar";
import s from "./Paired.module.css";

const ablations:Record<string,string>={sql:"本地分析",skills:"业务指引",comparison:"比较提醒",context:"上下文精简",preflight:"查询预检"};
export function Paired({run, cmp, ids}: {run: Batch; cmp?: Batch; ids: string[]}) {
  const label = (b: Batch) => [b.judge && "裁判 " + b.judge, b.without && "关闭" + (ablations[b.without] ?? b.without)].filter(Boolean).join(" · ");
  if (!cmp || !ids.length) return label(run) ? <small>{label(run)}</small> : null;
  const groups = [
    ["全部对比题", ids],
    ["双方均完成的业务题", ids.filter(id => [run.tasks[id],cmp.tasks[id]].every(t => t.completed && !t.error && t.reward_metric !== "privacy_rejection"))],
    ["隐私题", ids.filter(id => run.tasks[id].reward_metric === "privacy_rejection")],
  ] as const;
  const mixed = run.model !== cmp.model || run.judge !== cmp.judge || run.eval_mode !== cmp.eval_mode || run.privacy_aware_prompt !== cmp.privacy_aware_prompt;
  const changes=ids.map(id=>run.tasks[id].score-cmp.tasks[id].score);
  return <details className={s.panel}>
    <summary>提升 {changes.filter(d=>d>0).length}　持平 {changes.filter(d=>d===0).length}　下降 {changes.filter(d=>d<0).length}<span>对比明细</span></summary>
    {groups.map(([name,keys]) => {
      if (!keys.length) return null;
      const avg = (b: Batch) => pct(keys.reduce((sum,k)=>sum+b.tasks[k].score,0)/keys.length);
      return <div key={name}>{name} · {keys.length} 题<span>{avg(cmp)} → {avg(run)}</span></div>;
    })}
    {mixed && <div>两次评测设置不同，请分别核对模型和裁判。</div>}
    {label(cmp) && <div>对照组　{label(cmp)}</div>}
    {label(run) && <div>当前组　{label(run)}</div>}
  </details>;
}