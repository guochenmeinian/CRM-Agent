"use client";

import { useState } from "react";
import { motion } from "motion/react";
import type { Call } from "@/lib/api";
import Icon from "../ui/Icon";
import s from "./ResultChart.module.css";

type Point = { label: string; value: number };
type Chart = { source: string; title: string; kind: "bar" | "line"; points: Point[]; unit: string };

function decode(result: string): Chart | null {
  try {
    const c = JSON.parse(result).value;
    if (!["bar", "line"].includes(c.kind) || !["source", "title", "unit"].every((k) => typeof c[k] === "string")) return null;
    if (!Array.isArray(c.points) || !c.points.length || c.points.length > 30
      || !c.points.every((p: Point) => typeof p.label === "string" && Number.isFinite(p.value))) return null;
    return c;
  } catch {
    return null;
  }
}

const ease = [0.16, 1, 0.3, 1] as const;

export default function ResultChart({ call, onSource }: { call: Call; onSource?: (id: string) => void }) {
  const [at, hover] = useState<number | null>(null);
  const c = decode(call.result);
  if (!c) return null;
  const { points, unit } = c;
  const values = points.map((p) => p.value);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values) || (low ? 0 : 1);
  const width = Math.max(480, points.length * 96);
  const step = width / points.length;
  const x = (i: number) => (i + 0.5) * step;
  const y = (n: number) => 24 + (150 * (high - n)) / (high - low);
  const format = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
  const id = call.lineage?.id;
  return (
    <figure className={s.figure}>
      <figcaption>
        <span><strong>{c.title}</strong> <small>{unit}</small></span>
        {id && onSource && (
          <button onClick={() => onSource(id)}>
            <Icon name="layers" size={13} />
            Where is this from?
          </button>
        )}
      </figcaption>
      <div className={s.scroll}>
        <svg role="img" aria-label={c.title} viewBox={`0 0 ${width} 212`} style={{ minWidth: width }} onPointerLeave={() => hover(null)}>
          <line x2={width} y1={y(0)} y2={y(0)} stroke="currentColor" opacity=".35" />
          {c.kind === "line" && (
            <motion.polyline
              points={points.map((p, i) => [x(i), y(p.value)].join(",")).join(" ")}
              fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeLinejoin="round"
              initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.1, ease }}
            />
          )}
          {points.map(({ label, value }, i) => {
            const height = Math.abs(y(value) - y(0));
            const delay = Math.min(0.6, i * 0.06);
            return (
              <g key={label} textAnchor="middle" fontSize={12} fill="currentColor" className={at != null && at !== i ? s.dim : ""} onPointerEnter={() => hover(i)}>
                <title>{label} · {value} {unit}</title>
                <rect x={i * step} width={step} height={212} fill="transparent" />
                {c.kind === "bar" ? (
                  <motion.rect
                    x={x(i) - 24} width={48} rx={3} fill={value < 0 ? "#db7950" : "var(--accent)"}
                    initial={{ height: 0, y: y(0) }} animate={{ height, y: Math.min(y(0), y(value)) }} transition={{ duration: 0.8, delay, ease }}
                  />
                ) : (
                  <motion.circle cx={x(i)} cy={y(value)} fill="var(--accent)" initial={{ r: 0 }} animate={{ r: at === i ? 6 : 4 }} transition={{ delay: at == null ? delay + 0.3 : 0 }} />
                )}
                <motion.text x={x(i)} y={y(value) + (value < 0 ? 15 : -9)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: delay + 0.4 }}>{format(value)}</motion.text>
                <text x={x(i)} y={205}>{label.length > 11 ? `${label.slice(0, 10)}…` : label}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <details>
        <summary>Show data · {points.length} rows</summary>
        <table><tbody>
          {points.map((p) => <tr key={p.label}><th scope="row">{p.label}</th><td>{p.value} {unit}</td></tr>)}
        </tbody></table>
      </details>
    </figure>
  );
}
