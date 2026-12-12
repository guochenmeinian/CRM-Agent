"use client";

import type { RunRecord, TranscriptItem } from "@/lib/api";
import { num } from "@/lib/tools";
import Drawer, { Fold, Pre } from "./Drawer";
import Icon from "./Icon";
import s from "./Transcript.module.css";

/* 完整上下文：模型这一次实际收到的东西——系统提示、题目指令，以及每一轮它写的代码和拿回的输出，按顺序。 */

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

export default function Transcript({ record, onClose }: { record: RunRecord; onClose: () => void }) {
  const msgs = record.transcript ?? [];
  let step = 0;
  return (
    <Drawer wide onClose={onClose} head={<span className={s.headIcon}><Icon name="layers" size={18} /></span>}
      title="完整上下文" sub={`${msgs.length} 条消息 · ${record.model}`}>
      {record.system_prompt && (
        <Fold title="系统提示" hint={`${num(record.system_prompt.length)} 字`}>
          <Pre text={record.system_prompt} max={4000} />
        </Fold>
      )}
      <ol className={s.list}>
        {msgs.map((m, i) => <Item key={i} m={m} n={m.role === "assistant" ? ++step : step} />)}
      </ol>
    </Drawer>
  );
}
