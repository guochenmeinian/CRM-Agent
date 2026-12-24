"use client";

import { useEffect, useState, type RefObject } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { RunRecord } from "@/lib/api";
import { pop } from "../ui/Motion";
import Transcript from "./Transcript";
import Turn from "./Turn";
import type { useSession } from "./useSession";
import s from "./Chat.module.css";

/** Questions and answers of a session, followed by the run in progress. */
export default function Thread({ session, list, questionZh, onSources, onScore, onRetry }: {
  questionZh?: string;
  session: ReturnType<typeof useSession>;
  /** The scrolling element. It follows the run unless the user scrolled up. */
  list: RefObject<HTMLElement | null>;
  onSources?: (r: RunRecord, id: string | null) => void;
  onScore?: () => void;
  onRetry?: (r: RunRecord) => void;
}) {
  const { turns, live, justRan, seen } = session;
  const [log, setLog] = useState<RunRecord | null>(null);
  const grown = live
    ? live.steps.reduce((a, st) => a + st.text.length + st.calls.length * 1000 + st.calls.filter((c) => !c.pending).length, 0)
    : 0;
  useEffect(() => {
    const el = list.current;
    if (live && el && el.scrollHeight - el.scrollTop - el.clientHeight < 400) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [grown, live, list]);
  useEffect(() => {
    const el = list.current;
    if (el && !live) el.scrollTo({ top: el.scrollHeight });
  }, [turns[0]?.run_id, turns.length, live, list]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {turns.map((t, i) => (
        <div key={t.run_id}>
          <Question text={questionZh ?? t.query} still={t.run_id === justRan} />
          <Turn
            r={t} live={null}
            last={i === turns.length - 1 && !live}
            still={t.run_id === justRan}
            seen={t.run_id === justRan ? seen : undefined}
            onTests={() => onScore?.()}
            onLog={() => setLog(t)}
            onSources={onSources && ((id) => onSources(t, id))}
            onRetry={onRetry && (() => onRetry(t))}
          />
        </div>
      ))}
      {live && (
        <div>
          <Question text={questionZh ?? live.query} />
          <Turn key="live" r={null} live={live} seen={seen} onTests={() => undefined} onLog={() => undefined} />
        </div>
      )}
      <AnimatePresence>
        {log && <Transcript key="log" turns={turns} focus={log.run_id} onClose={() => setLog(null)} />}
      </AnimatePresence>
    </>
  );
}

/** A new question flies up from the input box. */
function Question({ text, still }: { text: string; still?: boolean }) {
  return (
    <div className={s.userRow}>
      <motion.div className={s.userBubble} style={{ originX: 1, originY: 1 }} initial={still ? false : { opacity: 0, y: 90, scale: 0.85 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={pop}>
        {text}
      </motion.div>
    </div>
  );
}
