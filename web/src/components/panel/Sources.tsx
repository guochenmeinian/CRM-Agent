"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { fmtMs, num } from "@/lib/tools";
import { tableOf, upstream, type Source } from "@/lib/sources";
import Icon from "../ui/Icon";
import { pop } from "../ui/Motion";
import s from "./Sources.module.css";

const COLS = 3;
const H = 70;
const GAP_X = 10;
const GAP_Y = 38;
const ROWS = 12;

type Spot = { x: number; y: number; w: number };

/** Inputs above, results below. A level with many nodes continues on the next line. */
function place(sources: Source[], width: number): { spots: Map<string, Spot>; height: number } {
  const depth = new Map<string, number>();
  for (const x of sources) depth.set(x.id, Math.max(-1, ...x.info.inputs.map((i) => depth.get(i) ?? -1)) + 1);
  const lines: Source[][] = [];
  for (let d = 0; d <= Math.max(0, ...depth.values()); d++) {
    const level = sources.filter((x) => depth.get(x.id) === d);
    for (let i = 0; i < level.length; i += COLS) lines.push(level.slice(i, i + COLS));
  }
  const spots = new Map<string, Spot>();
  lines.forEach((line, row) => {
    const w = Math.min(230, (width - GAP_X * (line.length - 1)) / line.length);
    const left = (width - w * line.length - GAP_X * (line.length - 1)) / 2;
    line.forEach((x, i) => spots.set(x.id, { x: left + i * (w + GAP_X), y: row * (H + GAP_Y), w }));
  });
  return { spots, height: Math.max(0, lines.length * (H + GAP_Y) - GAP_Y) };
}

const curve = (a: Spot, b: Spot) => {
  const x1 = a.x + a.w / 2, y1 = a.y + H, x2 = b.x + b.w / 2, y2 = b.y;
  const bend = Math.max(18, (y2 - y1) / 2);
  return `M${x1} ${y1} C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`;
};

export default function Sources({ sources, focus, onFocus, live, empty }: {
  sources: Source[]; focus: string | null; onFocus: (id: string | null) => void; live: boolean; empty: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const chosen = sources.find((x) => x.id === focus) ?? null;
  const lit = chosen ? upstream(sources, chosen.id) : null;
  const { spots, height } = place(sources, width);

  return (
    <div className={s.wrap} ref={box}>
      {!sources.length ? (
        <div className={s.empty}>
          <Icon name="layers" size={20} />
          <p>{live ? "Waiting for the first result…" : empty}</p>
        </div>
      ) : (
        <>
          <p className={s.lead}>
            {live ? "Building the answer…" : "The answer was built from these steps. Select one to see its rows."}
          </p>
          {width > 0 && (
            <motion.div className={s.graph} initial={false} animate={{ height }}>
              <svg width={width} height={height} aria-hidden="true">
                {sources.flatMap((x) => x.info.inputs.filter((i) => spots.has(i)).map((i) => {
                  const d = curve(spots.get(i)!, spots.get(x.id)!);
                  const on = lit ? lit.has(x.id) : live;
                  return (
                    <g key={`${i}-${x.id}`} className={lit && !on ? s.dim : ""}>
                      <motion.path d={d} className={s.edge} initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.6, ease: "easeOut" }} />
                      {on && <path d={d} className={s.flow} />}
                    </g>
                  );
                }))}
              </svg>
              {sources.map((x) => {
                const { x: left, y: top, w } = spots.get(x.id)!;
                return (
                  <motion.button
                    key={x.id}
                    className={`${s.node} ${x.id === focus ? s.on : ""} ${lit && !lit.has(x.id) ? s.dim : ""}`}
                    style={{ width: w, height: H }}
                    initial={{ opacity: 0, scale: 0.8, x: left, y: top - 14 }}
                    animate={{ opacity: 1, scale: 1, x: left, y: top }}
                    whileTap={{ scale: 0.97 }}
                    transition={pop}
                    aria-pressed={x.id === focus}
                    title={x.title}
                    onClick={() => onFocus(x.id === focus ? null : x.id)}
                  >
                    <small>
                      <Icon name={x.icon} size={12} />
                      {x.label}
                      <code title={x.id}>{x.id}</code>
                    </small>
                    <b>{x.title}</b>
                    <em>{x.info.rows != null ? `${num(x.info.rows)} ${x.info.rows === 1 ? "row" : "rows"}` : fmtMs(x.call.ms)}</em>
                  </motion.button>
                );
              })}
            </motion.div>
          )}
          <AnimatePresence mode="wait" initial={false}>
            {chosen && <Detail key={chosen.id} source={chosen} sources={sources} onFocus={onFocus} live={live} />}
          </AnimatePresence>
        </>
      )}
    </div>
  );
}

function Detail({ source, sources, onFocus, live }: { source: Source; sources: Source[]; onFocus: (id: string) => void; live: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const { call, info } = source;
  const table = tableOf(call.result);
  const inputs = sources.filter((x) => info.inputs.includes(x.id));
  useEffect(() => { ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, []);
  return (
    <motion.section ref={ref} className={s.detail} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8, transition: { duration: 0.12 } }}>
      <header>
        <b>{source.label} · {source.title}</b>
        <small>{fmtMs(call.ms)}</small>
      </header>
      {inputs.length > 0 && (
        <p className={s.inputs}>
          Reads
          {inputs.map((x) => <button key={x.id} onClick={() => onFocus(x.id)}>{x.id} · {x.title}</button>)}
        </p>
      )}
      <h3>{typeof call.args.query === "string" ? "Query" : "Rules"}</h3>
      <pre>{typeof call.args.query === "string" ? call.args.query : JSON.stringify(call.args, null, 2)}</pre>
      <h3>
        Rows
        {table && table.total > Math.min(ROWS, table.rows.length) && <small> first {Math.min(ROWS, table.rows.length)} of {num(table.total)}</small>}
      </h3>
      {!table ? (
        live ? <p className={s.quiet}>The preview is shown when the answer is complete.</p> : <pre>{call.result.slice(0, 1000)}</pre>
      ) : table.rows.length ? (
        <div className={s.table}>
          <table>
            <thead><tr>{table.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>
              {table.rows.slice(0, ROWS).map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} title={v}>{v}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      ) : <p className={s.quiet}>No rows matched.</p>}
      {info.expires && <p className={s.quiet}>Follow-up questions can reuse this result until {new Date(info.expires).toLocaleString()}.</p>}
    </motion.section>
  );
}
