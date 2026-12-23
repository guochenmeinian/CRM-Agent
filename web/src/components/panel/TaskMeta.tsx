import { METRIC_LABEL, SKILL_LABEL, SPLIT_LABEL, type TaskDetail } from "@/lib/api";
import s from "./Panel.module.css";

/** The benchmark task as defined upstream, with its field names. */
export default function TaskMeta({ task }: { task: TaskDetail }) {
  return (
    <div className={s.task}>
      <dl className={s.meta}>
        <dt>Set</dt>
        <dd>{SPLIT_LABEL[task.split]} · <code>idx {task.idx}</code></dd>
        <dt>Category</dt>
        <dd><code>{task.task}</code></dd>
        <dt>Skill</dt>
        <dd>{SKILL_LABEL[task.skill]}</dd>
        <dt>Asked by</dt>
        <dd>{task.agent_type === "internal" ? "An employee" : "A customer"}</dd>
        <dt>Scored by</dt>
        <dd><code>{METRIC_LABEL[task.reward_metric]}</code></dd>
        <dt>Expected answer</dt>
        <dd><code>{JSON.stringify(task.answer)}</code></dd>
      </dl>
      {[
        ["Persona", task.persona],
        ["Given to the agent (metadata.required)", task.metadata.required],
        ["Business hints (metadata.optional)", task.metadata.optional],
      ].map(([name, text]) => text.trim() && (
        <section key={name} className={s.long}>
          <h3>{name}</h3>
          <p>{text.trim().replace(/^[ \t]+/gm, "")}</p>
        </section>
      ))}
    </div>
  );
}
