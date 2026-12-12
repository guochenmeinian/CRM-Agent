/**
 * 上下文管理。
 *
 *   1. 输出预算              一次执行的输出超过预算就截断并标明总长；JSON 输出先压紧，再按数组元素截断。
 *   2. 缓存友好的上下文压缩  较早步骤的输出按块折叠成一行占位；变量还在 shell 里，模型需要时再打印。
 *                            只在发给模型时变换，存下来的记录不动；已折叠的部分不再变，前缀缓存只在边界移动时失效。
 *   3. 说明                  接在 system prompt 后面，告诉模型上面两条。正文在 prompts/notes.md。
 */

import { render } from "../prompts.js";

/** 一个工具结果最多给模型多少字符（约 2–3k token） */
export const TOOL_BUDGET = 8000;

// ------------------------------------------------------------------ 1. 工具结果
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** 递归删掉 null、空串、空数组、空对象（模型不需要知道某字段为空，省 token） */
export function prune(v: Json): Json | undefined {
  if (v === null || v === "") return undefined;
  if (Array.isArray(v)) {
    const out = v.map(prune).filter((x): x is Json => x !== undefined);
    return out.length ? out : undefined;
  }
  if (typeof v === "object") {
    const out: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v)) {
      const p = prune(x);
      if (p !== undefined) out[k] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return v;
}

/** 找最值得截断的数组：顶层或下一层里最长的那个（list_* 的结果一般是 {files: [...]} 或 {data: {items: [...]}}） */
function biggestArray(v: Json, path: string[] = [], depth = 0): { path: string[]; arr: Json[] } | null {
  if (Array.isArray(v)) return { path, arr: v };
  if (!v || typeof v !== "object" || depth > 2) return null;
  let best: { path: string[]; arr: Json[] } | null = null;
  for (const [k, x] of Object.entries(v)) {
    const hit = biggestArray(x, [...path, k], depth + 1);
    if (hit && hit.arr.length > 1 && (!best || JSON.stringify(hit.arr).length > JSON.stringify(best.arr).length)) best = hit;
  }
  return best;
}

function setAt(v: Json, path: string[], value: Json): Json {
  if (!path.length) return value;
  const [k, ...rest] = path;
  return { ...(v as Record<string, Json>), [k]: setAt((v as Record<string, Json>)[k], rest, value) };
}

/** 摘要字段的优先级：标识、名字、类型、状态、时间、大小、归属在前 */
const KEY_FIELD = /(^id$|_id$|Id$|name|title|subject|type|kind|status|state|email|owner|time|date|size|count|priority|role)/i;
/** 低价值的值：false、链接、哈希样的长串 */
const lowValue = (v: Json) => v === false || (typeof v === "string" && (/^https?:\/\//.test(v) || /^[0-9a-f]{24,}$/i.test(v)));

/** 列表里的一项缩成摘要：只留短的标量字段，按优先级取前 k 个（嵌套对象、长文本、链接、false 去掉） */
export function summarize(item: Json, k = Infinity, maxLen = 80): Json {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  const fields = Object.entries(item).filter(([, v]) =>
    (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= maxLen)) && !lowValue(v));
  const ranked = [...fields.filter(([key]) => KEY_FIELD.test(key)), ...fields.filter(([key]) => !KEY_FIELD.test(key))];
  return Object.fromEntries(ranked.slice(0, k)) as Json;
}

/**
 * 模型看到的工具结果，按顺序退让：
 *   1. 去缩进、删空字段，放得下就给全量；
 *   2. 最长的那个列表：每一项缩成摘要字段，但一项不少（列表通常是拿来总览的，细节再按 id 查）；
 *   3. 还放不下，才按条截断，并说明共几条、怎么缩小范围。
 * 例：{"items":[{…76 个字段…} × 19]} 69,530 字符
 *   → {"items":[{id,name,status,…} × 19],"_note":"…summary fields only…"}  ≤ 8,000 字符
 */
export function toolView(r: { ok: boolean; text: string }, budget = TOOL_BUDGET): string {
  const prefix = r.ok ? "" : "ERROR: ";
  let parsed: Json | undefined;
  try { parsed = JSON.parse(r.text) as Json; } catch { parsed = undefined; }
  if (parsed === undefined || typeof parsed !== "object" || parsed === null) return prefix + clip(r.text, budget);

  const data = prune(parsed) ?? {};
  const full = JSON.stringify(data);
  if (full.length <= budget) return prefix + full;

  const hit = biggestArray(data);
  if (hit && hit.arr.length > 1) {
    const where = hit.path.join(".") || "the result";
    const wrap = (obj: Json, key: string, note: string) =>
      JSON.stringify(Array.isArray(obj) ? { items: obj, [key]: note } : { ...(obj as object), [key]: note });
    const summaryNote = `all ${hit.arr.length} items in ${where} are listed with summary fields only (nested objects, `
      + `long text and links omitted; full result ${full.length} chars). Fetch an item by id for details.`;
    const withFields = (k: number) => wrap(setAt(data, hit.path, hit.arr.map((x) => summarize(x, k))), "_note", summaryNote);
    // 二分找每项最多能留几个字段，使全部条目放得下（至少 2 个：通常是 id + name）
    let fl = 2, fh = 40;
    if (withFields(fl).length <= budget) {
      while (fl < fh) {
        const mid = Math.ceil((fl + fh) / 2);
        if (withFields(mid).length <= budget) fl = mid; else fh = mid - 1;
      }
      return prefix + withFields(fl);
    }
    const brief = hit.arr.map((x) => summarize(x, 2));
    const note = (k: number) => `showing ${k} of ${hit.arr.length} items in ${where} (full result ${full.length} chars). `
      + "To see others, narrow the query (filters, fields, page size) or fetch specific items by id.";
    // 二分找能放下的最多条数
    let lo = 0, hi = hit.arr.length - 1;
    const render = (k: number) => wrap(setAt(data, hit.path, brief.slice(0, k)), "_truncated", note(k));
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (render(mid).length <= budget) lo = mid; else hi = mid - 1;
    }
    if (lo > 0) return prefix + render(lo);
  }
  return prefix + clip(full, budget);
}

function clip(s: string, budget: number): string {
  return s.length <= budget ? s : `${s.slice(0, budget)}… [truncated: ${s.length} chars total]`;
}

// ------------------------------------------------------------------ 2. 上下文压缩
type Msg = { role?: string; toolName?: string; content?: unknown; isError?: boolean };

const textLen = (content: unknown) => (Array.isArray(content)
  ? content.reduce((a: number, c: { text?: string }) => a + (c.text?.length ?? 0), 0) : String(content ?? "").length);

/**
 * 把较早步骤的执行输出折叠成一行占位，只留最近 KEEP 到 2×KEEP-1 步的完整输出。
 * 一道题是一轮，但要几十步：第 30 步时前面 29 次 execute 的输出全留着，上下文会涨到几万 token。
 *
 * 按块折叠：每攒满 KEEP 步才把最早的 KEEP 步一起折掉，折叠边界不是每步都动，前缀缓存只在边界移动那一步失效。
 *   KEEP = 8：第 1–15 步的输出都在；第 16 步时折掉第 1–8 步，留第 9–16 步；第 24 步时再折掉第 9–16 步。
 * 300 字符以内的短输出不折（折了也省不了多少）。返回新数组，不改入参：存下来的记录保持完整。
 */
export const KEEP_STEPS = 8;

export function compactHistory<T extends Msg>(messages: T[], keep = KEEP_STEPS): T[] {
  const results = messages.flatMap((m, i) => (m.role === "toolResult" ? [i] : []));
  const fold = Math.floor((results.length - keep) / keep) * keep;
  if (fold <= 0) return messages;
  const folded = new Set(results.slice(0, fold));
  return messages.map((m, i) => {
    if (!folded.has(i)) return m;
    const n = textLen(m.content);
    if (n <= 300) return m;
    return { ...m, content: [{ type: "text", text:
      `[elided: output of an earlier step (${n} chars). Print the variables again if you need it.]` }] };
  });
}

// ------------------------------------------------------------------ 3. 提示词
/** 接在 system prompt 后面（正文在 prompts/notes.md） */
export const notesPrompt = (): string => render("notes").trim();
