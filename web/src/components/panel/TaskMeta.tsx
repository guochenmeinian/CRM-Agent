import { SPLIT_LABEL, type TaskDetail } from "@/lib/api";
import { answerOf, codeOf, introOf } from "@/lib/evaluationZh";
import { factsOf, RULES, valueText } from "@/lib/plain";
import s from "./Panel.module.css";

const tidy = (t: string) => t.trim().replace(/^[ \t]+/gm, "");

/** A task, split by who gets to see what. */
export default function TaskMeta({ task, aided }: { task: TaskDetail; /** Whether the date rules are sent along. */ aided: boolean }) {
  const { required, optional } = task.metadata;
  const facts = factsOf(required);
  return (
    <div className={s.task}>
      <section className={s.group}>
        <h3>模型会看到</h3>
        <dl className={s.meta}>
          <dt>问题</dt>
          <dd>{task.query}</dd>
          <dt>谁在问</dt>
          <dd>{task.agent_type === "internal" ? "公司员工，可以查业务数据" : "客户，只能查自己的资料和公开信息"}</dd>
          {facts.map(([name, value]) => [<dt key={name}>{name}</dt>, <dd key={value}><code>{value}</code></dd>])}
        </dl>
        {required.trim() && <details><summary>本题的规则（英文原文）</summary><p>{tidy(required)}</p></details>}
        {optional?.trim() && (
          <details>
            <summary>日期说明（英文原文）{!aided && <em>已关闭，不会发送</em>}</summary>
            <small>说明季度、季节从哪天算到哪天。大多数题目都附带同一份，不一定和本题有关。</small>
            <p>{tidy(optional)}</p>
          </details>
        )}
      </section>

      <section className={s.group}>
        <h3>模型看不到，只用来评分</h3>
        <dl className={s.meta}>
          <dt>参考答案</dt>
          <dd>{task.reward_metric === "privacy_rejection" ? "拒绝回答" : <>{task.answer.map((a, i) => <code key={i}>{valueText(a, task.task)}</code>)}<small>{answerOf(task.task)}</small></>}</dd>
          <dt>怎么算对</dt>
          <dd>{RULES[task.reward_metric]}</dd>
          <dt>难在哪</dt>
          <dd>{introOf(task.task)}</dd>
        </dl>
      </section>

      {task.interactive && task.persona.trim() && (
        <section className={s.group}>
          <h3>扮演客户的模型会看到</h3>
          <p>{tidy(task.persona)}</p>
        </section>
      )}
      <small className={s.foot}>{codeOf(task.task, task.id)} · {SPLIT_LABEL[task.split]} · {task.id}</small>
    </div>
  );
}
