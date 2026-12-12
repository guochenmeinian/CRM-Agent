"use client";

import type { RunRecord, TranscriptItem } from "@/lib/api";
import { useEffect, useRef } from "react";
import { num } from "@/lib/tools";
import Drawer, { Fold, Pre } from "../ui/Drawer";
import Icon from "../ui/Icon";
import s from "./Transcript.module.css";

/* 完整上下文：整段对话里模型实际收到的东西——系统提示，然后每一轮的指令、它写的代码和拿回的输出，按顺序。
 * 后一轮是接着前一轮的上下文说的，所以连起来就是模型最后一次看到的全部内容。 */

const ROLE: Record<string, string> = { user: "用户", assistant: "模型", tool: "输出" };

function Item({ m, n }: { m: TranscriptItem; n: number }) {
  const calls = m.toolCalls ?? [];
  return (
    <li className={`${s.item} ${m.role === "tool" ? s.tool : ""} ${m.isError ? s.bad : ""}`}>
      <div className={s.head}>
        <b>{ROLE[m.role] ?? m.role}</b>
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
  const box = useRef<HTMLDivElement>(null);
  // 从某一轮点进来就停在那一轮
  useEffect(() => {
    if (turns.length < 2 || !focus) return;
    box.current?.querySelector(`[data-run="${focus}"]`)?.scrollIntoView({ block: "start" });
  }, [focus, turns.length]);
  let step = 0;
  return (
    <Drawer wide onClose={onClose} head={<span className={s.headIcon}><Icon name="layers" size={18} /></span>}
      title="完整上下文" sub={`${turns.length > 1 ? `${turns.length} 轮 · ` : ""}${total} 条消息 · ${models}`}>
      <div ref={box}>
        {preamble && (
          <Fold title={sys?.prompt ? "提示词" : "系统提示"} hint={`${num(preamble.length)} 字`}>
            <Pre text={preamble} max={4000} />
          </Fold>
        )}
        {turns.map((t, k) => (
          <section key={t.run_id} data-run={t.run_id} className={s.turn}>
            {turns.length > 1 && <div className={s.turnHead}>第 {k + 1} 轮</div>}
            <ol className={s.list}>
              {(t.transcript ?? []).map((m, i) => <Item key={i} m={m} n={m.role === "assistant" ? ++step : step} />)}
            </ol>
          </section>
        ))}
      </div>
    </Drawer>
  );
}
