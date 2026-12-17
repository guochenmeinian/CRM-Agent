"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import styles from "./Mascot.module.css";

export type Mood = "idle" | "think" | "happy" | "sorry";

/* 助手的小形象，四种造型：纸、墨团、机器人、史莱姆。都会眨眼，眼睛跟着鼠标走，按心情换嘴型和动作。
 * 选哪种存在本地，地址栏带 ?mascot=<造型> 也能切。 */

export const KINDS = ["paper", "pebble", "bot", "slime"] as const;
export type Kind = (typeof KINDS)[number];
const KEY = "appworld-lab.mascot";
const subs = new Set<() => void>();

function readKind(): Kind {
  if (typeof window === "undefined") return "paper";
  const q = new URLSearchParams(window.location.search).get("mascot");
  if (q && (KINDS as readonly string[]).includes(q)) { window.localStorage.setItem(KEY, q); return q as Kind; }
  const v = window.localStorage.getItem(KEY);
  return v && (KINDS as readonly string[]).includes(v) ? (v as Kind) : "paper";
}
export function setMascotKind(k: Kind) { window.localStorage.setItem(KEY, k); subs.forEach(f => f()); }
export const useMascotKind = () => useSyncExternalStore(
  (f) => { subs.add(f); return () => { subs.delete(f); }; }, readKind, () => "paper" as Kind);

const MOUTH: Record<Kind, Record<"idle" | "happy" | "sorry", string>> = {
  paper: { idle: "M29.2 42q2.8 2.4 5.6 0", happy: "M28 41.5q4 4.2 8 0", sorry: "M29 44q3-2.6 6 0" },
  pebble: { idle: "M29.4 41q2.6 2.2 5.2 0", happy: "M28.2 40.5q3.8 4 7.6 0", sorry: "M29.2 43q2.8-2.4 5.6 0" },
  bot: { idle: "M28 48.5h8", happy: "M27.5 47.5q4.5 3.6 9 0", sorry: "M28.5 49.5q3.5-2.6 7 0" },
  slime: { idle: "M29.4 45.5q2.6 2.2 5.2 0", happy: "M28 45q4 4.4 8 0", sorry: "M29.2 47.5q2.8-2.4 5.6 0" },
};
const EYES: Record<Kind, [number, number, number, number]> = {   // 左眼 x、右眼 x、y、竖直半径
  paper: [26, 38, 34, 3.7], pebble: [25.5, 38.5, 32, 4.2], bot: [26, 38, 33, 3.4], slime: [26.5, 37.5, 39, 3.5],
};
const MOUTH_O: Record<Kind, [number, number]> = { paper: [32, 43.5], pebble: [32, 42.5], bot: [32, 48.5], slime: [32, 47] };

function Shape({ kind, id }: { kind: Kind; id: string }) {
  switch (kind) {
    case "pebble": return <>
      <path className={styles.sprout} d="M32 9.5c0-3 .8-5.2 2.6-6.6" />
      <path className={styles.leaf} d="M34.2 3.4c2.4-1.8 5.6-1.6 7 .2-1.6 2-4.6 2.4-7 .4Z" />
      <path className={styles.ink} d="M32 9c14.6 0 23.5 10.6 23.5 24.6C55.5 48.4 46 58 32 58S8.5 48.4 8.5 33.6C8.5 19.6 17.4 9 32 9Z" />
      <ellipse className={styles.shine} cx="20" cy="21" rx="3.4" ry="1.9" transform="rotate(-35 20 21)" />
    </>;
    case "bot": return <>
      <path className={styles.line} d="M32 14V8" />
      <circle className={styles.knob} cx="32" cy="6.4" r="2.8" />
      <rect className={styles.paper} x="6.5" y="27" width="4.5" height="11" rx="2.2" />
      <rect className={styles.paper} x="53" y="27" width="4.5" height="11" rx="2.2" />
      <rect className={styles.paper} x="10.5" y="14" width="43" height="41" rx="15" />
      <rect className={styles.visor} x="16" y="23.5" width="32" height="19" rx="9.5" />
    </>;
    case "slime": return <>
      <defs>
        <radialGradient id={`${id}g`} cx="38%" cy="30%" r="75%">
          <stop offset="0" stopColor="#c9ecff" /><stop offset=".55" stopColor="#7cc6f6" /><stop offset="1" stopColor="#4f9fe3" />
        </radialGradient>
      </defs>
      <ellipse className={styles.shadow} cx="32" cy="59.5" rx="19" ry="2.4" />
      <path className={styles.goo} fill={`url(#${id}g)`} d="M32 7c3.4 7.6 9.2 12.4 14.6 17.8C52 30.2 56 35.6 56 43c0 9.6-9 15.5-24 15.5S8 52.6 8 43c0-7.4 4-12.8 9.4-18.2C22.8 19.4 28.6 14.6 32 7Z" />
      <path className={styles.gloss} d="M17.6 33.5c1-4.4 4-8 7.6-10.6" />
      <circle className={styles.glossDot} cx="27.8" cy="20.6" r="1.4" />
    </>;
    default: return <>
      <path className={styles.paper} d="M17 6.5h22.5L52 19v35.5a4.5 4.5 0 0 1-4.5 4.5h-31a4.5 4.5 0 0 1-4.5-4.5V11.5a5 5 0 0 1 5-5Z" />
      <path className={styles.fold} d="M39.5 6.8V15a4 4 0 0 0 4 4h8.2" />
    </>;
  }
}

export default function Mascot({ size = 48, mood = "idle", track = false, kind: forced, className = "" }:
  { size?: number; mood?: Mood; track?: boolean; kind?: Kind; className?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const id = useId().replace(/:/g, "");
  const chosen = useMascotKind();
  const kind = forced ?? chosen;
  const [gaze, setGaze] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!track || mood === "think") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
        const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260);
        setGaze({ x: (dx / d) * 2.6 * k, y: (dy / d) * 2.2 * k });
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => { window.removeEventListener("pointermove", onMove); cancelAnimationFrame(raf); };
  }, [track, mood]);

  const g = mood === "think" ? { x: 2.2, y: -2 } : track ? gaze : { x: 0, y: 0 };
  const [lx, rx, ey, ry] = EYES[kind];
  const cheekY = kind === "slime" ? 45 : kind === "bot" ? 47 : kind === "pebble" ? 40 : 42;
  const [ox, oy] = MOUTH_O[kind];

  return (
    <svg ref={ref} width={size} height={size} viewBox="0 0 64 64" className={`${styles.m} ${styles[kind]} ${styles[mood]} ${className}`} aria-hidden>
      <g className={styles.body}>
        <Shape kind={kind} id={id} />
        {kind !== "bot" && <>
          <ellipse className={styles.cheek} cx={lx - 5} cy={cheekY} rx="3.2" ry="2" />
          <ellipse className={styles.cheek} cx={rx + 5} cy={cheekY} rx="3.2" ry="2" />
        </>}
        <g style={{ transform: `translate(${g.x}px, ${g.y}px)` }} className={styles.gaze}>
          <g className={styles.eyes}>
            <ellipse cx={lx} cy={ey} rx={kind === "bot" ? 2.6 : 2.5} ry={ry} />
            <ellipse cx={rx} cy={ey} rx={kind === "bot" ? 2.6 : 2.5} ry={ry} />
          </g>
        </g>
        {mood === "think" ? <circle className={styles.mouthO} cx={ox} cy={oy} r="1.7" />
          : <path className={styles.mouth} d={MOUTH[kind][mood]} />}
      </g>
    </svg>
  );
}
