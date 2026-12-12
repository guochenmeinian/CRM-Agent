"use client";

import { useState } from "react";
import type { Check } from "@/lib/api";
import { items, normName, originalAnswer, parseAssert, type Parsed } from "@/lib/verify";
import Icon from "../ui/Icon";
import s from "./Verify.module.css";

/* 单元测试结果：每条测试是一句英文要求（assert ...），没通过的拆成“实际 / 应为 / 多了 / 少了”画出来，原始输出折叠在下面。 */

const KIND: [RegExp, string][] = [[/answers? match/i, "答案"], [/model changes/i, "改动范围"]];
const kindOf = (name: string) => KIND.find(([re]) => re.test(name))?.[1] ?? "数据";
const titleOf = (name: string) => {
  const t = name.replace(/\s+/g, " ").trim().replace(/^assert\s+/i, "").replace(/\.$/, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const show = (v: unknown) => (v == null ? "（空）" : typeof v === "string" ? v : JSON.stringify(v));

function Chips({ list, tone, max = 24 }: { list: string[]; tone: "add" | "miss" | "plain"; max?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, max);
  return (
    <span className={s.chips}>
      {shown.map((x, i) => <code key={i} className={s[tone]}>{x}</code>)}
      {list.length > max && <button onClick={() => setAll(v => !v)}>{all ? "收起" : `还有 ${list.length - max} 个`}</button>}
    </span>
  );
}

function Diff({ p }: { p: Parsed }) {
  if (p.kind === "in") {
    return (
      <div className={s.diff}>
        <div className={s.row}><label>出现了</label><Chips list={[p.item]} tone="add" /></div>
        <div className={s.row}><label>只允许</label><Chips list={p.allowed} tone="plain" max={12} /></div>
      </div>
    );
  }
  const list = p.actual.startsWith("[") || p.actual.startsWith("{");
  if (!list || (!p.extra && !p.missing)) {
    return (
      <div className={s.diff}>
        <div className={s.row}><label>实际</label><code className={s.add}>{p.actual}</code></div>
        <div className={s.row}><label>应为</label><code className={s.ok}>{p.expected}</code></div>
      </div>
    );
  }
  const nA = items(p.actual).length, nE = items(p.expected).length;
  return (
    <div className={s.diff}>
      <div className={s.row}><label>数量</label><span>实际 <b>{nA}</b> · 应为 <b>{nE}</b></span></div>
      {p.extra?.length ? <div className={s.row}><label>多了 {p.extra.length}</label><Chips list={p.extra} tone="add" /></div> : null}
      {p.missing?.length ? <div className={s.row}><label>少了 {p.missing.length}</label><Chips list={p.missing} tone="miss" /></div> : null}
    </div>
  );
}

function Test({ c, answer, expected, flip }: { c: Check; answer?: string; expected?: unknown; flip?: boolean }) {
  const [raw, setRaw] = useState(false);
  const kind = kindOf(c.name);
  const p = c.passed ? null : parseAssert(c.detail, flip);
  const showAnswer = kind === "答案" && expected !== undefined && expected !== null;
  return (
    <li className={`${s.test} ${c.passed ? s.pass : s.fail}`}>
      <div className={s.head}>
        <span className={s.mark}><Icon name={c.passed ? "check" : "x"} size={12} /></span>
        <span className={s.kind}>{kind}</span>
        <p>{titleOf(c.name)}</p>
      </div>
      {showAnswer && (
        <div className={s.diff}>
          <div className={s.row}><label>交的答案</label><code className={c.passed ? s.ok : s.add}>{answer || originalAnswer(p) || "（空）"}</code></div>
          <div className={s.row}><label>标准答案</label><code className={s.ok}>{show(expected)}</code></div>
        </div>
      )}
      {p && !(showAnswer && p.kind === "eq" && !p.extra) && <Diff p={p} />}
      {!c.passed && c.detail && (
        <>
          <button className={s.rawBtn} onClick={() => setRaw(v => !v)}>{raw ? "收起原始输出" : "原始输出"}</button>
          {raw && <pre className={s.raw}>{c.detail}</pre>}
        </>
      )}
    </li>
  );
}

export default function Verify({ checks, answer, expected, expectedFirst }: {
  checks: Check[]; answer?: string; expected?: unknown;
  expectedFirst?: string[];   // 断言左边是应为的那些测试（后端读 evaluation.py）
}) {
  const [more, setMore] = useState(false);
  const first = expectedFirst ? new Set(expectedFirst) : null;
  const flip = (c: Check) => (first ? first.has(normName(c.name)) : undefined);
  const bad = checks.filter(c => !c.passed);
  const good = checks.filter(c => c.passed);
  const ok = !bad.length;
  return (
    <div className={s.wrap}>
      <div className={s.verdict}>
        <span className={ok ? s.vOk : s.vBad}><Icon name={ok ? "check" : "x"} size={14} /></span>
        <div>
          <b>{ok ? "结果正确" : "结果不对"}</b>
          <small>{good.length}/{checks.length} 项对</small>
        </div>
      </div>
      {bad.length > 0 && (
        <ol className={s.list}>
          {bad.map((c, i) => <Test key={i} c={c} answer={answer} expected={expected} flip={flip(c)} />)}
        </ol>
      )}
      {good.length > 0 && (
        <>
          <button className={s.more} onClick={() => setMore(v => !v)}>
            <Icon name="arrow" size={11} className={more ? s.chevOpen : s.chev} />{ok ? `${good.length} 项都对` : `另外 ${good.length} 项对`}
          </button>
          {more && (
            <ol className={s.list}>
              {good.map((c, i) => <Test key={i} c={c} answer={answer} expected={expected} flip={flip(c)} />)}
            </ol>
          )}
        </>
      )}
    </div>
  );
}
