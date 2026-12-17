"use client";

import type { RunRecord, TranscriptItem } from "@/lib/api";
import { useEffect, useRef } from "react";
import { num } from "@/lib/tools";
import Drawer, { Fold, Pre } from "../ui/Drawer";
import Icon from "../ui/Icon";
import s from "./Transcript.module.css";

/* 完整上下文：整段对话里模型实际收到和说的东西，按先后。评测是一个执行 agent；对话里调度 agent 的每一步后面，
 * 接着它发出去的任务在执行 agent 那边的全过程（任务、代码、输出、复核）。 */

const ROLE: Record<string, string> = { user: "用户", assistant: "模型", tool: "输出" };
/** 对话里有两个 agent：调度（和用户说话、发任务）和执行（写代码办任务） */
const AGENT_ROLE: Record<string, Record<string, string>> = {
  orchestrator: { user: "用户", assistant: "调度", tool: "任务结果" },
  data: { user: "任务", assistant: "执行", tool: "输出" },
  planner: { user: "任务", assistant: "规划", tool: "输出" },
};

function roleOf(m: TranscriptItem): string {
  // plan：每个子 agent 标上自己的子任务 id，最后做修改的那个叫"最后"
  if (m.agent === "sub") {
    const who = m.sub === "final" ? "最后" : m.sub ?? "";
    if (m.role === "user") return `${who} ${m.text?.startsWith("Your reply has no code block") ? "提醒" : "子任务"}`;
    return `${who} ${m.role === "assistant" ? "执行" : "输出"}`;
  }
  if (m.agent === "data" && m.role === "user") return m.text?.startsWith("Before you finish") ? "复核" : `任务${m.task ? ` ${m.task}` : ""}`;
  return (m.agent && AGENT_ROLE[m.agent]?.[m.role]) ?? ROLE[m.role] ?? m.role;
}

function Item({ m, n }: { m: TranscriptItem; n: number }) {
  const calls = m.toolCalls ?? [];
  return (
    <li className={`${s.item} ${m.role === "tool" ? s.tool : ""} ${m.isError ? s.bad : ""}`}>
      <div className={s.head}>
        <b>{roleOf(m)}</b>
        {m.role === "assistant" && <small>第 {n} 步</small>}
        {m.role === "tool" && m.text && <small>{num(m.text.length)} 字</small>}
      </div>
      {m.text && (m.role === "tool" ? <Pre text={m.text} max={1200} /> : <p className={s.text}>{m.text}</p>)}
      {calls.map((c, i) => {
        const code = (c.args as { code?: unknown } | undefined)?.code;
        return <pre key={i} className={s.code}>{typeof code === "string" ? code : JSON.stringify(c.args, null, 1)}</pre>;
      })}
    </li>
  );
}

export default function Transcript({ turns, focus, onClose }: { turns: RunRecord[]; focus?: string; onClose: () => void }) {
  const total = turns.reduce((a, t) => a + (t.transcript?.length ?? 0), 0);
  const sys = turns.find(t => t.prompt || t.system_prompt);
  const preamble = sys?.prompt ?? sys?.system_prompt;
  const models = [...new Set(turns.map(t => t.model))].join("、");
  // 整段对话的用量：每一轮都把之前的上下文重新发一遍，所以输入 token 是逐轮累加的
  const tokens = turns.reduce((a, t) => a + (t.tokens ? t.tokens.prompt + t.tokens.output : 0), 0);
  const cached = turns.reduce((a, t) => a + (t.tokens?.cache_read ?? 0), 0);
  const cost = turns.reduce((a, t) => a + (t.cost ?? 0), 0);
  const usage = (t: RunRecord) => [t.tokens ? `${num(t.tokens.prompt + t.tokens.output)} tokens` : "", t.cost != null ? `$${t.cost.toFixed(4)}` : ""]
    .filter(Boolean).join(" · ");
  const box = useRef<HTMLDivElement>(null);
  // 从某一轮点进来就停在那一轮
  useEffect(() => {
    if (turns.length < 2 || !focus) return;
    box.current?.querySelector(`[data-run="${focus}"]`)?.scrollIntoView({ block: "start" });
  }, [focus, turns.length]);
  let step = 0;
  return (
    <Drawer wide onClose={onClose} head={<span className={s.headIcon}><Icon name="layers" size={18} /></span>}
      title="完整上下文" sub={[turns.length > 1 ? `${turns.length} 轮` : "", `${total} 条消息`, models,
        `${num(tokens)} tokens${cached ? `（缓存命中 ${num(cached)}）` : ""}`, `$${cost.toFixed(4)}`].filter(Boolean).join(" · ")}>
      <div ref={box}>
        {preamble && (
          <Fold title={sys?.prompt ? "提示词" : "系统提示"} hint={`${num(preamble.length)} 字`}>
            <Pre text={preamble} max={4000} />
          </Fold>
        )}
        {turns.map((t, k) => (
          <section key={t.run_id} data-run={t.run_id} className={s.turn}>
            {turns.length > 1 && <div className={s.turnHead}>第 {k + 1} 轮<small>{usage(t)}</small></div>}
            <ol className={s.list}>
              {(t.transcript ?? []).map((m, i) => <Item key={i} m={m} n={m.role === "assistant" ? ++step : step} />)}
            </ol>
          </section>
        ))}
      </div>
    </Drawer>
  );
}
