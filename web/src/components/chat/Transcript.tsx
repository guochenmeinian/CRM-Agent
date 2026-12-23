"use client";

import type { RunRecord, TranscriptItem } from "@/lib/api";
import { useEffect, useRef } from "react";
import { num } from "@/lib/tools";
import Drawer, { Fold, Pre } from "../ui/Drawer";
import { harnessLabel } from "../ui/HarnessPicker";
import Icon from "../ui/Icon";
import s from "./Transcript.module.css";

const isReminder = (text: string) => [
  "Verify the ID before submitting.", "Invalid output format!", "Call a tool, or finish with <check>",
  "The response was cut off. Give a shorter", "No complete reply was received. Call an available tool",
].some(prefix => text.startsWith(prefix));

function roleOf(m: TranscriptItem): string {
  if (m.role === "assistant") return "CRM Agent";
  if (m.role === "tool") return "Tool Result";
  if (m.role === "user") {
    if (m.text.startsWith("Salesforce instance output:")) return "Salesforce Observation";
    if (isReminder(m.text)) return "Format Reminder";
    return "User / Simulator";
  }
  return m.role;
}

function Item({ m, n }: { m: TranscriptItem; n: number }) {
  const isObs = m.role === "tool" || m.role === "user" && m.text.startsWith("Salesforce instance output:");
  const isErr = m.role === "user" && isReminder(m.text);
  return (
    <li className={`${s.item} ${isObs ? s.tool : ""} ${isErr ? s.bad : ""}`}>
      <div className={s.head}>
        <b>{roleOf(m)}</b>
        {m.role === "assistant" && <small>Turn {n}</small>}
        {isObs && <small>{num(m.text.length)} chars</small>}
      </div>
      {isObs ? <Pre text={m.text} max={1400} /> : <p className={s.text}>{m.text}</p>}
    </li>
  );
}

export default function Transcript({ turns, focus, onClose }: { turns: RunRecord[]; focus?: string; onClose: () => void }) {
  const total = turns.reduce((a, t) => a + (t.traj?.length ?? 0), 0);
  const source = turns.find(t => t.prompt);
  const preamble = source?.prompt;
  const models = [...new Set(turns.map((t) => t.model))].join(", ");
  const tokens = turns.reduce((a, t) => a + (t.tokens ? t.tokens.prompt + t.tokens.output : 0), 0);
  const cost = turns.reduce((a, t) => a + (t.cost ?? 0), 0);
  const usage = (t: RunRecord) =>
    [t.tokens ? `${num(t.tokens.prompt + t.tokens.output)} tokens` : "", t.cost != null ? `$${t.cost.toFixed(4)}` : ""]
      .filter(Boolean)
      .join(" · ");
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (turns.length < 2 || !focus) return;
    box.current?.querySelector(`[data-run="${focus}"]`)?.scrollIntoView({ block: "start" });
  }, [focus, turns.length]);

  let step = 0;
  return (
    <Drawer
      onClose={onClose}
      head={
        <span className={s.headIcon}>
          <Icon name="layers" size={18} />
        </span>
      }
      title="Full log"
      sub={[turns.length > 1 ? `${turns.length} runs` : "", `${total} messages`, models, `${num(tokens)} tokens`, cost > 0 ? `$${cost.toFixed(4)}` : ""]
        .filter(Boolean)
        .join(" · ")}
    >
      <div ref={box}>
        {preamble && (
          <Fold title={`System Prompt · ${harnessLabel(source?.harness)}`} hint={`${num(preamble.length)} chars`}>
            <Pre text={preamble} max={preamble.length} />
          </Fold>
        )}
        {turns.map((t, k) => (
          <section key={t.run_id} data-run={t.run_id} className={s.turn}>
            {turns.length > 1 && (
              <div className={s.turnHead}>
                Run {k + 1}
                <small>{usage(t)}</small>
              </div>
            )}
            <ol className={s.list}>
              {(t.traj ?? []).map((m, i) => (
                <Item key={i} m={m} n={m.role === "assistant" ? ++step : step} />
              ))}
            </ol>
          </section>
        ))}
      </div>
    </Drawer>
  );
}
