"use client";

import { useState } from "react";
import Icon from "../ui/Icon";
import s from "./Chat.module.css";

/* 顶栏上的题号和 session id：点一下复制 */

export function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (text: string) => { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200); };
  return [copied, copy] as const;
}

export function SessionId({ id }: { id: string }) {
  const [copied, copy] = useCopy();
  return (
    <button className={s.sid} title={`session ${id}`} onClick={() => copy(id)}>
      {copied ? <><Icon name="check" size={11} />已复制</> : <>session {id.slice(0, 8)}</>}
    </button>
  );
}

export function TaskId({ id, code, title }: { id: string; code: string; title: string }) {
  const [copied, copy] = useCopy();
  return (
    <button className={s.taskTag} onClick={() => copy(id)} title={title}>
      <Icon name={copied ? "check" : "flag"} size={12} /><code>{copied ? "已复制" : code}</code>
    </button>
  );
}
