import type { ContextStep } from "@/lib/api";
import s from "./ContextUsage.module.css";

const fmt = (n: number) => n.toLocaleString("en-US");

export default function ContextUsage({rows}: {rows?: ContextStep[]}) {
  const last = rows?.at(-1);
  if (!last || !rows) return null;
  const peak = Math.max(...rows.map(r=>r.before),1);
  return (
    <details className={s.box}>
      <summary>
        Context · {rows.length} {rows.length === 1 ? "step" : "steps"} · {fmt(last.after)} est.
        {last.budget > 0 && " / "+fmt(last.budget)}
        {last.overBudget && <span>Above soft budget</span>}
      </summary>
      <div className={s.body}>
        <div className={s.caption}>Input tokens per model call</div>
        <div className={s.scroll}>
          <table>
            <thead><tr><th>Step</th><th>Before est.</th><th>After est.</th><th>Shortened</th><th>API input</th></tr></thead>
            <tbody>{rows.map(r=>(
              <tr key={r.step}>
                <th scope="row">{r.step}</th>
                <td>{fmt(r.before)}</td>
                <td><strong>{fmt(r.after)}</strong>
                  <div className={s.bar} style={{width:(100*r.before/peak)+"%"}}>
                    <div style={{width:(100*r.after/Math.max(1,r.before))+"%"}}/>
                  </div>
                </td>
                <td>{r.compacted}</td><td>{r.prompt > 0 ? fmt(r.prompt) : "—"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p>Before and after are estimates. Shortened counts older tool previews in each request. API input includes cached tokens.</p>
      </div>
    </details>
  );
}
