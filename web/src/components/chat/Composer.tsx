"use client";

import type { KeyboardEvent, ReactNode } from "react";
import type { ModelOption } from "@/lib/api";
import Icon from "../ui/Icon";
import ModelPicker from "../ui/ModelPicker";
import s from "./Chat.module.css";

/* 输入框：字多了模型和发送按钮换到下一行。题目页里放的是原题指令，只读 */
export default function Composer({ value, onChange, ready, canSend, placeholder, running, models, model, onModel, onSend, onStop, fixed, extra }: {
  value: string; onChange: (v: string) => void; ready: boolean; canSend: boolean; placeholder: string; running: boolean;
  models: ModelOption[]; model: string; onModel: (id: string) => void;
  onSend: () => void; onStop: () => void; fixed?: boolean; extra?: ReactNode;
}) {
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSend(); }
  };
  const tall = value.length > 50 || value.includes("\n");
  return (
    <footer className={s.composer}>
      <div className={`${s.inputBox} ${tall ? s.inputTall : ""}`}>
        <div className={s.field}>
          <textarea value={value} onChange={e => onChange(e.target.value)} onKeyDown={onKey} readOnly={!ready || fixed}
            rows={Math.min(5, Math.max(1, Math.ceil(value.length / 48), value.split("\n").length))}
            placeholder={placeholder} />
        </div>
        {extra}
        <ModelPicker models={models} value={model} onChange={onModel} disabled={running} up />
        {running
          ? <button className={s.sendBtn} aria-label="停止" onClick={onStop}><Icon name="stop" size={15} /></button>
          : <button className={s.sendBtn} aria-label="发送" onClick={e => { e.stopPropagation(); onSend(); }} disabled={!canSend}><Icon name="send" size={17} /></button>}
      </div>
      <p className={s.footnote}>{fixed ? "Enter 开始" : "Enter 发送 · ⌘K 新对话"}</p>
    </footer>
  );
}
