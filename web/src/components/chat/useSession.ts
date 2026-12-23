import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getThread, type RunRecord, type streamRun } from "@/lib/api";
import { errMsg, rememberChat, restoreJobs, revision, serverSnapshot, snapshot, startJob, stopJob, subscribe, takeResult } from "./liveRuns";
export { errMsg } from "./liveRuns";

const empty: RunRecord[] = [];

/** A route observes one job. Navigation changes the observer, never the owner. */
export function useSession(runId: string, onSaved: (id: string) => void, task?: string) {
  const jobs = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const chat = task === undefined;
  const key = chat ? runId : "eval:" + (runId || task);
  const job = jobs.find(j => j.key === key);
  const [loaded, setLoaded] = useState({key:"", turns:empty});
  const [err, setErr] = useState("");
  const [failedQuery, setFailed] = useState("");
  const [justRan, setJustRan] = useState("");
  const seen = useRef(0);
  const turns = loaded.key === key ? loaded.turns : empty;
  const busy = !!job;
  useEffect(restoreJobs, []);
  useEffect(() => {
    if (chat) rememberChat(key);
    setErr("");
    setFailed("");
    setJustRan("");
    seen.current = 0;
  }, [key,chat]);

  useEffect(() => {
    let current = true;
    const active = snapshot().find(j => j.key === key);
    if (active && !active.parent) return;
    const done = takeResult(key);
    if (done?.error) {
      setErr(done.error);
      setFailed(done.query);
      if (!turns.length) return;
    }
    const id = done?.id || runId;
    if (!id || id.startsWith("draft-") || (active && turns.length)) return;
    getThread(id).then(all => {
      if (!current) return;
      setLoaded({key,turns:all});
      if (done?.id) {
        setJustRan(done.id);
        if (!chat) onSaved(all[0]?.run_id ?? id);
      }
    }).catch(e => { if (current) setErr(errMsg(e)); });
    return () => { current = false; };
    // Reload only on navigation and job transitions, never for each token.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, busy, runId, onSaved, chat]);

  function start(request: Parameters<typeof streamRun>[0], model: string, query: string) {
    if (busy) return;
    seen.current = 0;
    setErr("");
    setFailed("");
    startJob(key,request,model,query);
  }

  return { turns, live:job?.live ?? null, stopping:!!job?.stopping, err:err || job?.live.error || "",
    setErr, justRan, seen, start, stop:() => stopJob(key), jobs, job, revision:revision(), failedQuery };
}
