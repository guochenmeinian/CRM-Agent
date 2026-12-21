"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { METRIC_LABEL, SKILL_LABEL, SPLIT_LABEL, SPLITS, type SkillGroup, type Split, type TaskRow } from "@/lib/api";
import s from "./Questions.module.css";

export function QuizTabs({ on }: { on: "one" | "batch" }) {
  return (
    <nav className={s.tabs}>
      <Link href="/eval" className={on === "one" ? s.tabOn : ""}>
        Tasks
      </Link>
      <Link href="/eval/batch" className={on === "batch" ? s.tabOn : ""}>
        Batches
      </Link>
    </nav>
  );
}

const SKILLS: SkillGroup[] = ["workflow", "policy", "text", "database", "confidentiality"];
const COLORS = ["#252523", "#595953", "#81817a", "#acaca5", "#d4d4cf"];

export default function Questions({
  tasks,
  current,
  onPick,
}: {
  tasks: TaskRow[];
  current: string | null;
  onPick: (id: string) => void;
}) {
  const [choice, choose] = useState<Split | null>(null);
  const split = choice ?? tasks.find((t) => t.id === current)?.split ?? "b2b";
  const [skill, filter] = useState<SkillGroup | null>(null);
  const [category, select] = useState("");
  const [q, search] = useState("");
  const [limit, more] = useState(25);

  const [size, setSize] = useState<36 | 120 | 0 | null>(null);
  const active = tasks.find(t => t.id === current);
  const tier = size ?? (active && !active.core_rank ? 0 : (active?.core_rank ?? 0) > 36 ? 120 : 36);
  const available = useMemo(() => tasks.filter(t => t.split === split), [tasks, split]);
  const rows = useMemo(() => tier === 0 ? available : available
    .filter(t => t.core_rank != null && t.core_rank <= tier)
    .sort((a, b) => a.core_rank! - b.core_rank!), [available, tier]);
  const matched = rows.filter(
    (t) =>
      (!skill || skill === t.skill)
      && (!category || t.task === category)
      && [t.id, String(t.idx), t.task, t.query].some((v) => v.toLowerCase().includes(q.trim().toLowerCase())),
  );
  const types = [...new Set(rows.map((t) => t.task))].sort();
  const stats = SKILLS.map((k) => ({ k, n: rows.filter((t) => t.skill === k).length }));
  const total = rows.length;
  const conf = stats.at(-1)!.n;

  function toggle(k: SkillGroup) {
    filter(skill === k ? null : k);
    select("");
    more(25);
  }

  return (
    <section className={s.card}>
      <div className={s.banner}>
        <small>SALESFORCE AI RESEARCH · CRMARENA-PRO</small>
        <h1>CRMArena-Pro Benchmark</h1>
        <p>Holistic Assessment of LLM Agents Across Diverse Business Scenarios and Interactions (B2B &amp; B2C · 22 Tasks · 8,560 Instances).</p>
        <div className={s.options}>
          {SPLITS.map((sp) => (
            <button
              key={sp}
              aria-pressed={sp === split}
              onClick={() => {
                choose(sp);
                filter(null);
                select("");
                more(25);
                search("");
              }}
            >
              {SPLIT_LABEL[sp]} <b>{tasks.filter((t) => t.split === sp).length.toLocaleString()}</b>
            </button>
          ))}
        </div>
        <div className={s.options} role="group" aria-label="Evaluation set">
          {([36, 120, 0] as const).map(n => (
            <button key={n} aria-pressed={tier === n} onClick={() => {
              setSize(n);
              filter(null);
              select("");
              search("");
              more(25);
            }}>
              {n === 36 ? "Core 36 · 12 × 3" : n === 120 ? "Core 120 · 12 × 10" : `Full split · ${available.length}`}
            </button>
          ))}
        </div>
      </div>
      <div className={s.explain}>
        <strong>{split.endsWith("_interactive") ? "InteractiveChatEnv (Multi-Turn)" : "ChatEnv (Single-Turn)"}</strong>
        {split.endsWith("_interactive")
          ? "LLMUserSimulationEnv reveals task requirements incrementally based on user persona until ###STOP###."
          : "Full task query and metadata provided upfront; CRM Agent queries Salesforce via SOQL/SOSL and submits via <respond>."}
      </div>
      <div className={s.chart}>
        <div>
          <b>Distribution</b>　{types.length} tasks · {total - conf} business · {conf} confidentiality
        </div>
        <div className={s.stack}>
          {stats.map(({ k, n }, i) => (
            <button key={k} title={`${SKILL_LABEL[k]} (${n})`} aria-label={SKILL_LABEL[k]} style={{ flex: n || 1, background: COLORS[i] }} onClick={() => toggle(k)} />
          ))}
        </div>
        <div className={s.legend}>
          {stats.map(({ k, n }, i) => (
            <button key={k} aria-pressed={skill === k} onClick={() => toggle(k)}>
              <i style={{ background: COLORS[i] }} />
              {SKILL_LABEL[k]} <b>{n}</b>
            </button>
          ))}
        </div>
      </div>
      <div className={s.filters}>
        <input
          aria-label="Search tasks"
          placeholder="Search query, idx, or task category…"
          value={q}
          onChange={(e) => {
            search(e.target.value);
            more(25);
          }}
        />
        <select
          aria-label="Task category"
          value={category}
          onChange={(e) => {
            select(e.target.value);
            filter(null);
            more(25);
          }}
        >
          <option value="">All {types.length} task categories</option>
          {types.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <p>
        {matched.length} tasks · evaluated {matched.filter((t) => t.last_run).length}
      </p>
      {matched.slice(0, limit).map((t) => (
        <button className={s.row} key={t.id} aria-pressed={current === t.id} onClick={() => onPick(t.id)}>
          <small>
            {t.core_rank ? `#${t.core_rank} · ` : ""}idx={t.idx} ({t.id})　·　{t.task}　·　{t.agent_type}　·　{METRIC_LABEL[t.reward_metric]}
            {t.last_run ? `　·　score=${t.last_run.score.toFixed(2)}` : ""}
          </small>
          <span>{t.query}</span>
        </button>
      ))}
      {limit < matched.length && (
        <button className={s.more} onClick={() => more(limit + 50)}>
          Load more · {limit} / {matched.length}
        </button>
      )}
    </section>
  );
}
