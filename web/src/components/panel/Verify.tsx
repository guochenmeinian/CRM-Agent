"use client";

import type { RunRecord } from "@/lib/api";
import { quoteConflict } from "@/lib/quoteAudit";
import Icon from "../ui/Icon";
import s from "./Verify.module.css";

const show = (v: unknown) => {
  if (v == null || v === "") return "None";
  if (Array.isArray(v)) {
    const clean = v.map((x) => (x == null ? "None" : String(x)));
    return clean.length ? JSON.stringify(clean) : "None";
  }
  return typeof v === "string" ? v : JSON.stringify(v);
};

export default function Verify({
  record,
  expected,
  revisedFrom,
}: {
  record: RunRecord;
  expected: Array<string | null>;
  revisedFrom?: number;
}) {
  const conflict = expected.length === 1 && expected[0] === null && quoteConflict(record.task_id);
  const fuzzy = record.reward && typeof record.reward === "object" ? record.reward : null;
  const sc = Number(record.score ?? 0);
  const ok = fuzzy ? fuzzy.f1 > 0 : sc >= 1;

  return (
    <div className={s.wrap}>
      <div className={s.verdict}>
        <span className={ok ? s.vOk : s.vBad}>
          <Icon name={ok ? "check" : "x"} size={14} />
        </span>
        <div>
          <b>{fuzzy ? `F1 Score: ${fuzzy.f1.toFixed(4)}` : `${revisedFrom != null ? "Dev" : "Official"} Reward: ${sc}`}</b>
          <small>
            {revisedFrom != null && `Reviewed v1 · source #${revisedFrom} · `}metric: {record.reward_metric} · eval_mode: {record.eval_mode}
            {record.privacy_aware_prompt ? " · privacy_aware_prompt=True" : ""}
          </small>
        </div>
      </div>

      {conflict && (
        <div className={s.row}>
          <strong>Review official label</strong>
          <span>The official answer is None. The quote includes {conflict}, which conflicts with Product Quantity Limits. The official score is unchanged.</span>
        </div>
      )}
      <div className={s.diff}>
        <div className={s.row}>
          <label>Submitted</label>
          <code className={ok ? s.ok : s.add}>{record.answer || "(empty)"}</code>
        </div>
        {record.parsed_answer && (
          <div className={s.row}>
            <label>Parsed by evaluator</label>
            <code>{show(record.parsed_answer)}</code>
          </div>
        )}
        <div className={s.row}>
          <label>Ground truth</label>
          <code className={s.ok}>{show(expected)}</code>
        </div>
      </div>

      {fuzzy && (
        <ol className={s.list}>
          {[
            ["Token F1", fuzzy.f1.toFixed(4)],
            ["Exact Match (EM)", String(fuzzy.em)],
            ["BLEU", fuzzy.bleu.toFixed(4)],
            ["ROUGE-1 / 2 / L", (["rouge-1", "rouge-2", "rouge-l"] as const).map((k) => fuzzy.rouge[k].toFixed(4)).join(" / ")],
          ].map(([name, value]) => (
            <li key={name} className={s.test}>
              <span className={s.kind}>{name}</span>
              <p>{value}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
