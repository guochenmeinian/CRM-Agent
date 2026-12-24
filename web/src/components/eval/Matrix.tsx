import {useState} from "react";
import type { Batch, TaskRow } from "@/lib/api";
import { codeOf, introOf, titleOf, zh } from "@/lib/evaluationZh";
import { pct } from "./EvalSidebar";
import { change } from "./compare";
import s from "./Eval.module.css";

export default function Matrix({ run, cmp, tasks, shown, category, onCategory, onTask }: {
  run: Batch; cmp?: Batch; tasks: Map<string, TaskRow>;
  shown: (id: string) => boolean;
  category: string; onCategory: (c: string) => void; onTask: (id: string) => void;
}) {
  const [hover,setHover] = useState("");
  const by = new Map<string, string[]>();
  for (const [id,t] of Object.entries(run.tasks)) {
    if (!by.has(t.task)) by.set(t.task,[]);
    by.get(t.task)!.push(id);
  }
  const rows = [...by].map(([name, ids]) => {
    ids.sort((a,b)=>(tasks.get(a)?.core?.rank ?? Infinity)-(tasks.get(b)?.core?.rank ?? Infinity)||a.localeCompare(b));
    const score = ids.reduce((sum,id)=>sum+run.tasks[id].score,0)/ids.length;
    const before = cmp && ids.every(id=>cmp.tasks[id]) ? ids.reduce((sum,id)=>sum+cmp.tasks[id].score,0)/ids.length : null;
    return {name,ids,score,before};
  }).sort((a,b)=>a.score-b.score || a.name.localeCompare(b.name));
  const current = rows.find(r=>r.name===(category || hover)) ?? rows[0];
  if (!current) return null;
  return <section className={s.matrix} aria-label="分类表现">
    <header><b>分类表现</b><span><i className={s.cOk}/>满分</span><span><i className={s.cPart}/>部分得分</span><span><i className={s.cBad}/>零分</span>{cmp && <span>↑ 提升　↓ 下降</span>}</header>
    <div className={s.analysis}>
      <div className={s.gridRows}>
        {rows.map(({name,ids,score,before})=>
          <div key={name} className={s.group} data-active={current.name===name} onMouseEnter={()=>setHover(name)} onFocus={()=>setHover(name)}>
            <button className={s.pickGroup} onClick={()=>onCategory(name)} aria-pressed={name===category} title="筛选此类题目">
              {titleOf(name)}<span>{before != null && <small>{pct(before)} → </small>}{pct(score)}</span>
            </button>
            <div className={s.cells}>{ids.map(id=>{
              const a=run.tasks[id], moved=change(a,cmp?.tasks[id]);
              const text = [codeOf(name, id), zh(id) ?? tasks.get(id)?.query, a.error?"执行异常":pct(a.score)].join(" · ");
              return <button type="button" key={id} onClick={()=>onTask(id)} aria-label={text} title={text}
                className={`${s.cell} ${a.score>=1?s.cOk:a.score>0?s.cPart:s.cBad} ${shown(id)&&(!category||category===name)?"":s.cellDim}`}>
                {a.error?"!":moved==="better"?"↑":moved==="worse"?"↓":a.score===0?"×":a.score<1?"◐":""}
              </button>;
            })}</div>
          </div>)}
      </div>
      <aside className={s.brief}>
        <div>难在哪</div>
        <h3>{titleOf(current.name)}</h3>
        <p>{introOf(current.name)}</p>
        <button onClick={()=>onCategory(current.name)}>{category===current.name?"取消筛选":"只看这类题"} ↘</button>
      </aside>
    </div>
  </section>;
}
