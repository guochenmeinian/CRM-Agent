import type { Batch, TaskRow } from "@/lib/api";
import { pct } from "./EvalSidebar";
import { change } from "./compare";
import s from "./Eval.module.css";

/** Every task as one cell, by category, weakest category first. */
export default function Matrix({ run, cmp, tasks, shown, category, onCategory, onTask }: {
  run: Batch; cmp?: Batch; tasks: Map<string, TaskRow>;
  shown: (id: string) => boolean;
  category: string; onCategory: (c: string) => void; onTask: (id: string) => void;
}) {
  const by = new Map<string, string[]>();
  for (const id of Object.keys(run.tasks)) {
    const k = run.tasks[id].task;
    by.set(k, [...(by.get(k) ?? []), id]);
  }
  const rows = [...by].map(([name, ids]) => ({ name, ids, score: ids.reduce((a, id) => a + run.tasks[id].score, 0) / ids.length }))
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  const open = Math.max(0, run.total - run.n);
  let i = 0;
  return (
    <section className={s.matrix} aria-label="Results by category">
      <header>
        <b>Where it succeeds and fails</b>
        <span><i className={s.cOk} />Correct</span>
        <span><i className={s.cPart} />Partly</span>
        <span><i className={s.cBad} />Wrong</span>
        {cmp && <span><i className={`${s.cOpen} ${s.moved}`} />Changed</span>}
      </header>
      {rows.map(({ name, ids, score }) => (
        <div key={name} className={`${s.mRow} ${category && category !== name ? s.mDim : ""}`}>
          <button className={s.mName} aria-pressed={category === name} onClick={() => onCategory(name)} title="Show only this category">{name.replaceAll("_", " ")}</button>
          <b>{pct(score)}</b>
          <div className={s.cells}>
            {ids.map((id) => {
              const a = run.tasks[id];
              const moved = change(a, cmp?.tasks[id]);
              const word = a.score >= 1 ? "Correct" : a.score > 0 ? `Partly correct, ${a.score.toFixed(2)}` : a.error ? "Run failed" : "Wrong";
              const text = `${word}${moved ? moved === "better" ? ", improved" : ", got worse" : ""}: ${tasks.get(id)?.query ?? id}`;
              return (
                <button key={id} style={{ animationDelay: `${Math.min(700, i++ * 9)}ms` }} title={text} aria-label={text} onClick={() => onTask(id)}
                  className={`${s.cell} ${a.score >= 1 ? s.cOk : a.score > 0 ? s.cPart : s.cBad} ${moved ? s.moved : ""} ${shown(id) ? "" : s.cellDim}`}>
                  {moved === "better" ? "↑" : moved === "worse" ? "↓" : ""}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {open > 0 && (
        <div className={s.mRow}>
          <span className={s.mName}>not done yet</span>
          <b>{open}</b>
          <div className={s.cells}>
            {Array.from({ length: Math.min(open, 120) }, (_, k) => <i key={k} className={`${s.cell} ${s.cOpen} ${run.status === "running" && k < 4 ? s.cellLive : ""}`} />)}
          </div>
        </div>
      )}
    </section>
  );
}
