"use client";

import { useEffect, useRef, useState } from "react";
import { AGENT_LABEL, AGENTS, listModels, type ModelOption } from "@/lib/api";
import styles from "./ModelPicker.module.css";

/* 模型切换：选择存在本地，随每次运行发给后端；后端不认识的模型会回到默认。 */

const KEY = "appworld-lab.model";

export function useModelChoice() {
  const [models, setModels] = useState<ModelOption[]>([]);
  const [model, setModel] = useState("");
  useEffect(() => {
    listModels().then(c => {
      setModels(c.models);
      const saved = typeof window !== "undefined" ? window.localStorage.getItem(KEY) : null;
      setModel(c.models.some(m => m.id === saved) ? saved! : c.default);
    }).catch(() => {});
  }, []);
  const choose = (id: string) => {
    setModel(id);
    window.localStorage.setItem(KEY, id);
  };
  return { models, model, choose };
}

const check = <svg className={styles.check} width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="m3 7.2 2.6 2.6L11 4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;

/** 执行 agent 的变体（题目页用），同样存在本地 */
const AGENT_KEY = "appworld-lab.agent";
export function useAgentChoice() {
  const [agent, setAgent] = useState<string>(AGENTS[0]);
  useEffect(() => {
    const saved = window.localStorage.getItem(AGENT_KEY);
    if (saved && (AGENTS as readonly string[]).includes(saved)) setAgent(saved);
  }, []);
  const choose = (id: string) => { setAgent(id); window.localStorage.setItem(AGENT_KEY, id); };
  const options: ModelOption[] = AGENTS.map((id, i) => ({ id, label: AGENT_LABEL[id], provider: "", vendor: "", default: i === 0 }));
  return { agents: options, agent, chooseAgent: choose };
}

export default function ModelPicker({ models, value, onChange, disabled, up = false, head = "模型", stacked = false }: {
  models: ModelOption[]; value: string; onChange: (id: string) => void; disabled?: boolean;
  up?: boolean;   // 放在输入框里时向上弹出
  head?: string;
  stacked?: boolean;   // 变体选择：窄菜单
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  if (models.length === 0) return null;
  const current = models.find(m => m.id === value) ?? models[0];

  return (
    <div className={styles.wrap} ref={box}>
      <button type="button" className={styles.trigger} onClick={() => setOpen(o => !o)} disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open} title={`${head}：${current.id}`}>
        <span>{current.label}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M2 6.5 5 3.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className={`${styles.menu} ${up ? styles.up : ""} ${stacked ? styles.stacked : ""}`} role="listbox" aria-label={`选择${head}`}>
          <small className={styles.menuHead}>{head}</small>
          {models.map(m => (
            <button key={m.id} type="button" role="option" aria-selected={m.id === current.id}
              className={m.id === current.id ? styles.on : ""} onClick={() => { onChange(m.id); setOpen(false); }}>
              <span className={styles.name}>{m.label}{m.default && <em>默认</em>}</span>
              {!stacked && <small>{m.vendor || m.provider}</small>}
              {m.id === current.id && check}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
