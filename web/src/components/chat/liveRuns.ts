import { cancelRun, getRun, resumeRun, streamRun, type RunFrame, type OrgType } from "@/lib/api";
import { applyEvent } from "./Steps";
import type { Live } from "./Turn";

// One owner per request, independent of mounted routes. Observers never submit requests.
export type Job = {
  key: string;
  chat: boolean;
  org?: OrgType;
  parent?: string;
  live: Live;
  stopping: boolean;
  replaying: boolean;
  stream?: string;
  cursor?: string;
};
const STORAGE = "crm.pending.v1";
const LAST = "crm.lastChat";
const empty: Job[] = [];
let jobs = empty;
let restored = false;
let version = 0;
const listeners = new Set<() => void>();
export const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const snapshot = () => jobs;
export const serverSnapshot = () => empty;
export const revision = () => version;
export const errMsg = (e: unknown) => String(e instanceof Error ? e.message : e);

export function rememberChat(key: string) {
  try { sessionStorage.setItem(LAST, key); } catch { /* storage disabled */ }
}
export function lastChat() {
  try { return sessionStorage.getItem(LAST) || ""; } catch { return ""; }
}
export const chatUrl = (id: string) => id ? "/?run=" + encodeURIComponent(id) : "/";
export function showChat(id: string) {
  rememberChat(id);
  history.pushState(null, "", chatUrl(id));
}

function publish() {
  // Save the projection and cursor together. A replay starts strictly after this snapshot.
  try {
    const pending = jobs.filter(j => j.stream && j.cursor);
    if (pending.length) sessionStorage.setItem(STORAGE, JSON.stringify(pending));
    else sessionStorage.removeItem(STORAGE);
  } catch { /* In-memory switching still works when the tab quota is exhausted. */ }
  for (const fn of listeners) fn();
}

function patch(job: Job, changes: Partial<Job>) {
  if (owners.get(job.key) !== job && !changes.key) return;
  const i = jobs.findIndex(j => j.key === job.key);
  if (i < 0) return;
  Object.assign(job, changes);
  jobs = jobs.map((j, index) => index === i ? {...job} : j);
  publish();
}

const owners = new Map<string, Job>();
export function stopJob(key: string) {
  const job = owners.get(key);
  if (!job || job.stopping) return;
  patch(job, {stopping:true});
  if (job.live.runId) void cancel(job);
}
async function cancel(job: Job) {
  try { await cancelRun(job.live.runId); }
  catch (e) { patch(job, {stopping:false, live:{...job.live,error:"Could not stop: " + errMsg(e)}}); }
}

export type Settlement = { id: string; error: string; query: string };
const settled = new Map<string, Settlement>();
export function takeResult(key: string) {
  const value = settled.get(key);
  settled.delete(key);
  return value;
}

function launch(job: Job, request?: Parameters<typeof streamRun>[0], model = "") {
  if (owners.has(job.key)) return;
  owners.set(job.key, job);
  jobs = [{...job}, ...jobs];
  publish();
  let result = "";
  function accept(e: RunFrame) {
    let live = job.live;
    if (e.type === "status" && e.run_id) {
      live = {...live,runId:e.run_id};
      if (job.chat && !job.parent && job.key !== e.run_id) {
        const old = job.key;
        owners.delete(old);
        owners.set(e.run_id, job);
        if (lastChat() === old) rememberChat(e.run_id);
        if (location.pathname === "/" && new URLSearchParams(location.search).get("run") === old)
          history.replaceState(null, "", chatUrl(e.run_id));
        patch(job, {key:e.run_id});
      }
    } else if (e.type === "result") result = e.record.run_id;
    else if (e.type === "error") live = {...live,error:e.message};
    else {
      live = {...live,steps:applyEvent(live.steps,e)};
      if (e.type === "step_end" && e.contextStep) {
        const previous = (live.contextSteps ?? []).filter(row => row.step !== e.step);
        live = {...live,contextSteps:[...previous,e.contextStep]};
      }
    }
    // Keep the pre-result cursor until the final record can be fetched after a reload.
    if (!result) patch(job,{live,stream:e.stream,cursor:e.cursor});
    if (e.type === "status" && job.stopping && live.runId) void cancel(job);
  }
  async function listen() {
    let error = "";
    try {
      if (request) await streamRun(request, model, accept, undefined, () => patch(job,{replaying:true}));
      else await resumeRun(job.stream!, job.cursor!, accept);
    } catch (e) {
      error = errMsg(e);
      // A trimmed stream may still have a durable result. Never POST the inference again.
      if (job.live.runId) {
        try { result = (await getRun(job.live.runId)).run_id; } catch { /* report original error */ }
      }
    }
    settled.set(job.key,{id:result,error:result ? "" : error || job.live.error || "No result received",query:job.live.query});
    if (settled.size > 50) settled.delete(settled.keys().next().value!);
    owners.delete(job.key);
    jobs = jobs.filter(j => j.key !== job.key);
    version++;
    publish();
  }
  void listen();
}

export function startJob(key: string, request: Parameters<typeof streamRun>[0], model: string, query: string) {
  const chat = !request.taskId;
  if (chat && !request.parent) {
    key = "draft-" + crypto.randomUUID();
    showChat(key);
  }
  launch({key,chat,parent:request.parent,org:request.orgType,stopping:false,replaying:false,
    live:{steps:[],error:"",started:Date.now(),runId:"",query}},request,model);
}

export function restoreJobs() {
  if (restored) return;
  restored = true;
  let saved: Job[];
  try { saved = JSON.parse(sessionStorage.getItem(STORAGE) || "[]"); } catch { return; }
  if (!Array.isArray(saved)) return;
  for (const job of saved) {
    if (job?.key && job.live?.runId && job.stream && job.cursor && Array.isArray(job.live.steps))
      launch({...job,replaying:true});
  }
}
