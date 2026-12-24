import type { ContextStep } from "@/lib/api";
import s from "./ContextUsage.module.css";

const fmt = (n: number) => n.toLocaleString("en-US");

export default function ContextUsage({rows}: {rows?: ContextStep[]}) {
  const last = rows?.at(-1);
  if (!last || !rows) return null;
  // Runs recorded before summaries were introduced shortened single results instead.
  const summarized = last.failed !== undefined;
  const peak = Math.max(...rows.map(r=>r.before),1);
  return (
    <details className={s.box}>
      <summary>
        模型每次读了多少内容 · 最后一次约 {fmt(last.after)} token
        {last.overBudget && <span>超过上限 {fmt(last.budget)}</span>}
      </summary>
      <div className={s.body}>
        <div className={s.caption}>模型没有记忆，每次都要重读之前的全部内容</div>
        <div className={s.scroll}>
          <table>
            <thead><tr><th>第几次</th><th>全部内容</th><th>精简后发送</th><th>{summarized ? "写了摘要" : "精简了几条旧结果"}</th><th>接口实际计数</th></tr></thead>
            <tbody>{rows.map(r=>(
              <tr key={r.step}>
                <th scope="row">{r.step}</th>
                <td>{fmt(r.before)}</td>
                <td><strong>{fmt(r.after)}</strong>
                  <div className={s.bar} style={{width:(100*r.before/peak)+"%"}}>
                    <div style={{width:(100*r.after/Math.max(1,r.before))+"%"}}/>
                  </div>
                </td>
                <td>{summarized ? (r.failed ? "没写成" : r.compacted ? "是" : "—") : r.compacted}</td><td>{r.prompt > 0 ? fmt(r.prompt) : "—"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p>{last.budget > 0 && (summarized
          ? `超过 ${fmt(last.budget)} token 时，把较早的对话写成一段摘要。最近两步保留原样，完整的查询结果仍可重新读取。`
          : `超过 ${fmt(last.budget)} token 时，从最早的查询结果开始换成一行摘要。最近两步保留原样，模型需要时可以重新读取。`)}前两列是估算值。</p>
      </div>
    </details>
  );
}
