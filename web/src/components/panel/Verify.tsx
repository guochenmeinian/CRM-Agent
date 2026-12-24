"use client";

import type { RunRecord } from "@/lib/api";
import { quoteConflict } from "@/lib/quoteAudit";
import { RULES, valueText, verdictOf } from "@/lib/plain";
import Icon from "../ui/Icon";
import s from "./Verify.module.css";

/** The result first, then why, then the two answers. Raw metrics stay folded. */
export default function Verify({ record: r, expected, revisedFrom }: {
  record: RunRecord; expected: Array<string | null>; revisedFrom?: number;
}) {
  const conflict = expected.length === 1 && expected[0] === null && quoteConflict(r.task_id);
  const fuzzy = r.reward && typeof r.reward === "object" ? r.reward : null;
  const v = verdictOf(r, expected);
  const parsed = (r.parsed_answer ?? []).map((x) => x ?? "None");
  const list = (values: Array<string | null>) => values.map((x) => valueText(x, r.task)).join("、");
  return (
    <div className={s.wrap}>
      <div className={s.verdict}>
        <span className={s[v.tone]}><Icon name={v.tone === "ok" ? "check" : v.tone === "part" ? "activity" : "x"} size={14} /></span>
        <div>
          <b>{v.title}</b>
          <p>{v.why}</p>
        </div>
      </div>

      <dl className={s.pair}>
        <dt>模型的回答</dt>
        <dd>{r.answer ? valueText(r.answer, r.task) : "没有回答"}</dd>
        <dt>参考答案</dt>
        <dd>{r.reward_metric === "privacy_rejection" ? "拒绝回答" : list(expected)}</dd>
      </dl>

      {conflict && <p className={s.note}><b>参考答案可能有误</b>参考答案是“没有违规”，但报价里的 {conflict} 超过了数量上限。这里保留官方分数。</p>}

      <details className={s.more}>
        <summary>评分细节</summary>
        <dl>
          <dt>评分规则</dt><dd>{RULES[r.reward_metric]}</dd>
          {!fuzzy && parsed.length > 0 && r.reward_metric !== "privacy_rejection" && <><dt>评分时提取到</dt><dd>{list(parsed)}</dd></>}
          {fuzzy && <>
            <dt>用词重合（F1）</dt><dd>{fuzzy.f1.toFixed(2)}</dd>
            <dt>完全一致</dt><dd>{fuzzy.em ? "是" : "否"}</dd>
            <dt>BLEU</dt><dd>{fuzzy.bleu.toFixed(2)}</dd>
            <dt>ROUGE-1 / 2 / L</dt><dd>{(["rouge-1", "rouge-2", "rouge-l"] as const).map((k) => fuzzy.rouge[k].toFixed(2)).join(" / ")}</dd>
          </>}
          <dt>日期说明</dt><dd>{r.eval_mode === "aided" ? "已附带" : "未附带"}</dd>
          <dt>隐私提醒</dt><dd>{r.privacy_aware_prompt ? "已开启" : "未开启"}</dd>
          {revisedFrom != null && <><dt>修订自</dt><dd>第 {revisedFrom} 号原题</dd></>}
        </dl>
      </details>
    </div>
  );
}
