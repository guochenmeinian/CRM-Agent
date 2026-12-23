"use client";

import { useEffect, useRef, useId, type ReactNode } from "react";
import { animate, motion, MotionConfig, useReducedMotion } from "motion/react";
import s from "./Motion.module.css";

/* Shared motion: one spring for things that move, one for things that pop in. */
export const glide = { type: "spring", stiffness: 420, damping: 36 } as const;
export const pop = { type: "spring", stiffness: 340, damping: 24 } as const;

export default function Motion({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user" transition={glide}>{children}</MotionConfig>;
}

/** A choice between a few options. The highlight slides to the selected one. */
export function Segmented<T extends string>({ value, options, onChange, label, disabled }: {
  value: T; options: readonly (readonly [T, ReactNode])[]; onChange: (v: T) => void; label: string; disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={s.seg} role="group" aria-label={label}>
      {options.map(([k, text]) => (
        <button key={k} type="button" aria-pressed={k === value} disabled={disabled} onClick={() => onChange(k)}>
          {k === value && <motion.i layoutId={id} className={s.pill} />}
          <span>{text}</span>
        </button>
      ))}
    </div>
  );
}

/** On or off, with the knob sliding between the two. */
export function Switch({ on, onChange, children, title, disabled }: {
  on: boolean; onChange: (v: boolean) => void; children: ReactNode; title?: string; disabled?: boolean;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} className={s.switch} title={title} disabled={disabled} onClick={() => onChange(!on)}>
      <i><motion.b layout /></i>
      {children}
    </button>
  );
}

/** A number that counts up from its previous value. */
export function Count({ value, format }: { value: number; format: (v: number) => string }) {
  const el = useRef<HTMLSpanElement>(null);
  const from = useRef(0);
  const still = useReducedMotion();
  const print = useRef(format);
  print.current = format;
  useEffect(() => {
    if (still) {
      if (el.current) el.current.textContent = print.current(value);
      return;
    }
    const run = animate(from.current, value, {
      duration: 0.9,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => {
        from.current = v;
        if (el.current) el.current.textContent = print.current(v);
      },
    });
    return () => run.stop();
  }, [value, still]);
  return <span ref={el}>{format(value)}</span>;
}
