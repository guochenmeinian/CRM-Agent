"use client";

import type { RunRecord } from "@/lib/api";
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
}: {
  record: RunRecord;
  expected: Array<string | null>;
}) {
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
          <b>{fuzzy ? `F1 Score: ${fuzzy.f1.toFixed(4)}` : `Official Reward: ${sc}`}</b>
          <small>
            metric: {record.reward_metric} · eval_mode: {record.eval_mode}
            {record.privacy_aware_prompt ? " · privacy_aware_prompt=True" : ""}
          </small>
        </div>
      </div>

      <div className={s.diff}>
        <div className={s.row}>
          <label>Submitted (&lt;respond&gt;)</label>
          <code className={ok ? s.ok : s.add}>{record.answer || "(empty)"}</code>
        </div>
        {record.parsed_answer && (
          <div className={s.row}>
            <label>Evaluator Parsed</label>
            <code>{show(record.parsed_answer)}</code>
          </div>
        )}
        <div className={s.row}>
          <label>Ground Truth (answer)</label>
          <code className={s.ok}>{show(expected)}</code>
        </div>
      </div>

      {fuzzy && (
        <ol className={s.list}>
          <li className={`${s.test} ${s.pass}`}>
            <div className={s.head}>
              <span className={s.kind}>Token F1</span>
              <p>{fuzzy.f1.toFixed(4)}</p>
            </div>
          </li>
          <li className={`${s.test} ${s.pass}`}>
            <div className={s.head}>
              <span className={s.kind}>Exact Match (EM)</span>
              <p>{String(fuzzy.em)}</p>
            </div>
          </li>
          <li className={`${s.test} ${s.pass}`}>
            <div className={s.head}>
              <span className={s.kind}>BLEU</span>
              <p>{fuzzy.bleu.toFixed(4)}</p>
            </div>
          </li>
          <li className={`${s.test} ${s.pass}`}>
            <div className={s.head}>
              <span className={s.kind}>ROUGE-1 / 2 / L</span>
              <p>
                {fuzzy.rouge["rouge-1"].toFixed(4)} / {fuzzy.rouge["rouge-2"].toFixed(4)} / {fuzzy.rouge["rouge-l"].toFixed(4)}
              </p>
            </div>
          </li>
        </ol>
      )}
    </div>
  );
}
