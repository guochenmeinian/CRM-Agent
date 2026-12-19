/**
 * Node bridge to scripts/run_baseline.py (official SalesforceAIResearch/CRMArena evaluation runner).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { AGENT_ROOT, REPO_ROOT } from "../config.js";
import type { ModelOption, Usage } from "../models.js";
import type { CrmTask, EvalMode } from "../sandbox/crm/tasks.js";
import type { Emit, ToolCall } from "../sandbox/types.js";

export interface FuzzyReward {
  em: number;
  f1: number;
  bleu: number;
  rouge: {
    "rouge-1": number;
    "rouge-2": number;
    "rouge-l": number;
  };
}

export interface BaselineResult {
  task_id: number;
  task_type: string;
  gt_answer: Array<string | null> | null;
  parsed_answer: string[] | null;
  answer: string;
  reward: number | FuzzyReward;
  error: string;
  agent_info: Record<string, unknown>;
  calls: ToolCall[];
  usage: Usage[];
  prompt: string;
  traj: Array<{ role: string; content: string }>;
}

export interface BaselineParams {
  evalMode?: EvalMode;
  privacyAwarePrompt?: boolean;
  instruction?: string;
  history?: unknown[];
}

export type BaselineRunner = (
  task: CrmTask,
  model: ModelOption,
  crmDir: string,
  timeoutMs: number,
  params: BaselineParams,
  emit: Emit,
) => Promise<BaselineResult>;

function resolvePython(): string {
  if (process.env.CRM_PYTHON) return process.env.CRM_PYTHON;
  const venvPy = join(REPO_ROOT, "data", ".react", "bin", "python");
  return existsSync(venvPy) ? venvPy : "python3";
}

export const runOfficialBaseline: BaselineRunner = (task, model, crmDir, timeoutMs, params, emit) =>
  new Promise((resolve, reject) => {
    const child = spawn(resolvePython(), ["-B", join(AGENT_ROOT, "scripts", "run_baseline.py")], {
      env: Object.fromEntries(
        Object.entries(process.env).filter(([k]) =>
          /^(PATH|HOME|HTTPS_PROXY|HTTP_PROXY|NO_PROXY|SSL_CERT_FILE|REQUESTS_CA_BUNDLE|SALESFORCE_B2B_.*|SALESFORCE_B2C_.*|CRM_JUDGE_MODEL)$/.test(
            k,
          ),
        ),
      ),
      stdio: ["pipe", "pipe", "ignore"],
      timeout: timeoutMs,
    });
    let result: BaselineResult | undefined;
    let error = "";
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const ev = JSON.parse(line);
        if (ev.type === "finish") result = ev;
        else if (ev.type === "failure") error = "CRMArena-Pro: " + ev.reason + (ev.status ? " HTTP " + ev.status : "");
        else emit(ev);
      } catch {
        error = "无法解析 CRMArena-Pro 进程输出";
      }
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0 && result && !error) resolve(result);
      else reject(new Error(error || (signal ? "评测进程超时或中断" : "CRMArena-Pro 进程未返回结果")));
    });
    child.stdin.on("error", reject);
    child.stdin.end(
      JSON.stringify({
        dir: crmDir,
        org_type: task.org_type,
        interactive: task.interactive,
        eval_mode: params.evalMode ?? "aided",
        privacy_aware_prompt: Boolean(params.privacyAwarePrompt),
        idx: task.idx,
        model: model.id,
        key: model.apiKey,
        base: model.baseUrl,
        instruction: params.instruction ?? "",
        history: params.history ?? [],
      }),
    );
  });
