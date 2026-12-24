"use client";

import { useEffect, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import type { EvalMode, Harness } from "@/lib/api";
import HarnessPicker from "../ui/HarnessPicker";
import Icon from "../ui/Icon";
import ModelPicker, { useModelChoice } from "../ui/ModelPicker";
import { Switch } from "../ui/Motion";
import s from "./RunBar.module.css";

const KEY = "crmarena.setup";
type Setup = { harness: Harness; evalMode: EvalMode; privacy: boolean };

/** Agent, model and prompt options. The same choice applies to one task and to a whole set. */
export function useSetup() {
  const [setup, set] = useState<Setup>({ harness: "crm-pi", evalMode: "aided", privacy: false });
  const choice = useModelChoice();
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      set({
        harness: saved.harness === "crmarena-react" ? "crmarena-react" : "crm-pi",
        evalMode: saved.evalMode === "default" ? "default" : "aided",
        privacy: saved.privacy === true,
      });
    } catch { /* keep the defaults */ }
  }, []);
  const change = (patch: Partial<Setup>) => {
    const next = { ...setup, ...patch };
    set(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  };
  return { ...setup, ...choice, change };
}

export default function RunBar({ setup, what, note, action, confirm, onRun, onStop, running, stopping, disabled }: {
  setup: ReturnType<typeof useSetup>;
  /** What will run, in words. */
  what: ReactNode;
  note?: ReactNode;
  action: string;
  /** Asked before a large run starts. */
  confirm?: string;
  onRun: () => void | Promise<void>;
  onStop?: () => void;
  running?: boolean;
  stopping?: boolean;
  disabled?: boolean;
}) {
  const [armed, arm] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => arm(false), [action, confirm]);
  const locked = !!running || busy;

  async function press() {
    if (running) return onStop?.();
    if (confirm && !armed) return arm(true);
    arm(false);
    setBusy(true);
    try {
      await onRun();
    } finally {
      setBusy(false);
    }
  }

  return (
    <footer className={s.bar}>
      <div className={s.what}>
        <b>{what}</b>
        {note && <small>{note}</small>}
      </div>
      <div className={s.setup}>
        <HarnessPicker value={setup.harness} onChange={(harness) => setup.change({ harness })} disabled={locked} />
        <ModelPicker models={setup.models} value={setup.model} onChange={setup.choose} disabled={locked} up />
        <Switch on={setup.evalMode === "aided"} disabled={locked} onChange={(on) => setup.change({ evalMode: on ? "aided" : "default" })}
          title="告诉模型季度、季节从哪天算到哪天">日期说明</Switch>
        <Switch on={setup.privacy} disabled={locked} onChange={(privacy) => setup.change({ privacy })}
          title="提醒模型不要透露客户隐私和公司机密">隐私提醒</Switch>
      </div>
      <motion.button layout className={`${s.run} ${armed ? s.armed : ""}`} whileTap={{ scale: 0.95 }} disabled={(running && stopping) || (!running && disabled) || busy && !running} onClick={() => void press()} onBlur={() => arm(false)}>
        <Icon name={running ? "stop" : armed ? "alert" : "bolt"} size={14} />
        <motion.span layout="position">{running ? (stopping ? "停止中…" : "停止") : armed ? confirm : busy ? "启动中…" : action}</motion.span>
      </motion.button>
    </footer>
  );
}
