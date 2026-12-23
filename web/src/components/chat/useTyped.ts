import { useEffect, useState, type RefObject } from "react";

const TICK_MS = 30;

/**
 * Show text as if typed, even when the model returns it in large pieces. The more is waiting, the faster it goes.
 * `seen` keeps the position when the running turn is replaced by the finished one.
 */
export function useTyped(text: string, on: boolean, seen?: RefObject<number>): { text: string; typing: boolean } {
  const [n, setN] = useState(() => (on ? seen?.current ?? 0 : Infinity));
  const typing = on && n < text.length;
  useEffect(() => {
    if (!typing) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = setTimeout(() => {
      const next = still ? text.length : Math.min(text.length, n + Math.max(2, Math.ceil((text.length - n) / 12)));
      if (seen) seen.current = next;
      setN(next);
    }, still ? 0 : TICK_MS);
    return () => clearTimeout(t);
  }, [n, text, typing, seen]);
  return { text: typing ? text.slice(0, n) : text, typing };
}
