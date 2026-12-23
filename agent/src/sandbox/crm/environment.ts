/**
 * Node client for scripts/crm_env.py: the official CRMArena-Pro environment (Salesforce org, simulated user,
 * Evaluator) as a JSONL RPC subprocess. One subprocess = one episode, mirroring the official runner.
 */
import type { ToolDefinition } from "../../agent/tools/index.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { AGENT_ROOT, REPO_ROOT } from "../../config.js";

export function resolvePython(): string {
  if (process.env.CRM_PYTHON) return process.env.CRM_PYTHON;
  const venvPy = join(REPO_ROOT, "data", ".react", "bin", "python");
  return existsSync(venvPy) ? venvPy : "python3";
}

/** Only pass through what upstream needs (proxy, Salesforce credentials, judge model). */
export const pythonEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|HOME|HTTPS_PROXY|HTTP_PROXY|NO_PROXY|SSL_CERT_FILE|REQUESTS_CA_BUNDLE|SALESFORCE_B2B_.*|SALESFORCE_B2C_.*|CRM_JUDGE_MODEL)$/.test(k),
    ),
  );

export interface ToolCallMessage {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
export type Message = { role: string; content: string; tool_calls?: ToolCallMessage[]; tool_call_id?: string };
export type EnvAction = { name: "execute" | "respond"; content: string };

export interface EnvOpenParams {
  dir: string;
  org_type: string;
  interactive: boolean;
  eval_mode: string;
  privacy_aware_prompt: boolean;
  idx: number;
  model: string;
  key: string;
  base: string;
  instruction: string;
  max_turns?: number;
  max_user_turns?: number;
}

export interface EnvOpened {
  idx: number;
  task_type: string;
  gt_answer: Array<string | null> | null;
  interactive: boolean;
  agent_type: "internal" | "external";
  /** Free chat: a user instruction instead of a benchmark task, with the reward stubbed to 0. */
  free: boolean;
  max_turns: number;
  schema: Array<{ object: string; fields: Record<string, string> }>;
  /** Definitions of the tools that tool() runs. */
  tools: ToolDefinition[];
  /** Task question (or the free-chat instruction) and its metadata, as upstream env.reset() returns them. */
  query: string;
  metadata: { required?: string; optional?: string | null };
  /** Upstream rendering of this episode: ChatAgent.reset() messages and REACT_RULE_STRING. The runner checks that
   * agent/prompts renders the same text. */
  upstream: { messages: Message[]; rule: string };
}

export interface EnvStepResult {
  observation: string;
  reward: unknown;
  done: boolean;
  info: { end_reason?: { source: string; message: string; content: unknown; parsed_answer?: string[] }; observation_size?: number };
  current_user_turn: number;
  ms: number;
}

export interface CrmEnv {
  open(params: EnvOpenParams): Promise<EnvOpened>;
  step(action: EnvAction): Promise<EnvStepResult>;
  /** One read-only tool call outside the official step protocol. Calls may overlap. */
  tool(name: string, args: Record<string, unknown>): Promise<{ value?: unknown; error?: string }>;
  close(): Promise<void>;
}

export type OpenEnv = (opts: { timeoutMs: number }) => CrmEnv;

export class CrmEnvironment implements CrmEnv {
  private child: ChildProcessWithoutNullStreams;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private dead: Error | null = null;
  private stderrTail = "";

  constructor(opts: { timeoutMs: number; script?: string; python?: string; args?: string[]; extraEnv?: Record<string, string> }) {
    const script = opts.script ?? join(AGENT_ROOT, "scripts", "crm_env.py");
    this.child = spawn(opts.python ?? resolvePython(), ["-B", script, ...(opts.args ?? [])], {
      env: { ...pythonEnv(), ...opts.extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
      timeout: opts.timeoutMs,
    });
    this.child.stderr.on("data", (b: Buffer) => {
      this.stderrTail = (this.stderrTail + b.toString("utf8")).slice(-4000);
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        const e = msg.error;
        p.reject(new Error(`CRMArena-Pro: ${e.reason}${e.status ? " HTTP " + e.status : ""}${e.message ? ": " + e.message : ""}`));
      } else p.resolve(msg.result);
    });
    const fail = (e: Error) => {
      this.dead = e;
      for (const p of this.pending.values()) p.reject(e);
      this.pending.clear();
    };
    this.child.on("error", fail);
    this.child.on("close", (code, signal) => {
      const tail = this.stderrTail.trim().split("\n").slice(-3).join(" | ");
      fail(new Error(signal ? "环境进程超时或中断" : `环境进程已退出 (code ${code})${tail ? ": " + tail : ""}`));
    });
    this.child.stdin.on("error", () => undefined);
  }

  private call<T>(method: string, params?: unknown): Promise<T> {
    if (this.dead) return Promise.reject(this.dead);
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  open(params: EnvOpenParams) {
    return this.call<EnvOpened>("open", params);
  }

  step(action: EnvAction) {
    return this.call<EnvStepResult>("step", { action });
  }

  tool(name: string, args: Record<string, unknown>) {
    return this.call<{ value?: unknown; error?: string }>("tool", { name, arguments: args });
  }

  async close() {
    if (this.dead) return;
    await Promise.race([this.call("close").catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]);
    this.child.kill();
  }
}

export const openCrmEnvironment: OpenEnv = (opts) => new CrmEnvironment(opts);
