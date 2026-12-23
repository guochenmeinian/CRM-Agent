"use client";

import type { KeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { ModelOption } from "@/lib/api";
import Icon from "../ui/Icon";
import ModelPicker from "../ui/ModelPicker";
import s from "./Chat.module.css";

/* 输入框：字多了模型和发送按钮换到下一行 */
export default function Composer({ value, onChange, ready, canSend, placeholder, running, models, model, onModel, onSend, onStop, stopping }: {
  value: string; onChange: (v: string) => void; ready: boolean; canSend: boolean; placeholder: string; running: boolean;
  models: ModelOption[]; model: string; onModel: (id: string) => void;
  onSend: () => void; onStop: () => void; stopping: boolean;
}) {
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSend(); }
  };
  const tall = value.length > 50 || value.includes("\n");
  return (
    <footer className={s.composer}>
      <div className={`${s.inputBox} ${tall ? s.inputTall : ""} ${running ? s.inputBusy : ""}`}>
        <div className={s.field}>
          <textarea value={value} onChange={e => onChange(e.target.value)} onKeyDown={onKey} readOnly={!ready} aria-label="Message"
            rows={Math.min(5, Math.max(1, Math.ceil(value.length / 48), value.split("\n").length))}
            placeholder={placeholder} />
        </div>
        <ModelPicker models={models} value={model} onChange={onModel} disabled={running} up />
        <motion.button className={`${s.sendBtn} ${running ? s.stopBtn : ""}`} aria-label={running ? "Stop" : "Send"} whileTap={{ scale: 0.86 }}
          disabled={running ? stopping : !canSend} onClick={running ? onStop : onSend}>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={String(running)} initial={{ scale: 0, rotate: -60 }} animate={{ scale: 1, rotate: 0 }} exit={{ scale: 0, rotate: 60 }}>
              <Icon name={running ? "stop" : "send"} size={16} />
            </motion.span>
          </AnimatePresence>
        </motion.button>
      </div>
      <p className={s.footnote}>{stopping ? "Stopping. The steps so far are kept." : running ? "Working. Switch chats or open Evaluation without stopping this run." : "Enter to send · ⌘K for a new chat"}</p>
    </footer>
  );
}
