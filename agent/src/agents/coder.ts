/**
 * 代码 agent：一个 agent，一个 execute 工具，在 IPython 里写 Python 调 9 个应用的 API。
 *
 * 为什么是写代码而不是一个 API 一个工具：AppWorld 一道题的标准解法平均要调几十次 API（多的上百次，
 * 比如把所有歌单翻页、按条件筛选再逐首下载），写成循环一次执行完；做成 457 个工具，模型得一次次地调，
 * 上下文也放不下 457 份工具定义。
 *
 * 提示词：prompts/coder.md。不随题目变化的部分（角色、API 目录、做法）在前，主管和时间在最后，前缀缓存能跨题命中。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { render } from "../prompts.js";
import type { TaskBrief } from "../sandbox/appworld/client.js";

/** 不进目录的应用：api_docs 在提示词里单独说明 */
const HIDDEN = new Set(["api_docs"]);

/**
 * API 目录：每个应用一行，列出所有 API 名（9 个应用加 supervisor，约 8,600 字符）。
 * 例：spotify (55): show_account, signup, …, show_liked_songs, download_song, …
 */
export function apiCatalog(dataDir: string): string {
  const dir = join(dataDir, "api_docs", "standard");
  if (!existsSync(dir)) return "(API docs not found: call apis.api_docs.show_app_descriptions() to list the apps.)";
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().flatMap((f) => {
    const app = basename(f, ".json");
    if (HIDDEN.has(app)) return [];
    const apis = Object.keys(JSON.parse(readFileSync(join(dir, f), "utf-8")) as Record<string, unknown>);
    return [`${app} (${apis.length}): ${apis.join(", ")}`];
  }).join("\n");
}

const catalogs = new Map<string, string>();

export function coderPrompt(dataDir: string, brief: TaskBrief): string {
  if (!catalogs.has(dataDir)) catalogs.set(dataDir, apiCatalog(dataDir));
  const s = brief.supervisor;
  return render("coder", {
    catalog: catalogs.get(dataDir)!,
    supervisor_name: `${s.first_name} ${s.last_name}`, supervisor_email: s.email, supervisor_phone: s.phone_number,
    datetime: brief.datetime,
  });
}

/** 发给模型的第一条用户消息：就是题面 */
export const taskPrompt = (brief: TaskBrief) => `Task: ${brief.instruction}`;
