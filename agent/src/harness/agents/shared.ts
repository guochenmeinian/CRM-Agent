/**
 * 各个 agent 共用的部件，全部照搬 AppWorld 官方实现（github.com/StonyBrookNLP/appworld @ 42b5bcf，Apache-2.0）：
 *   renderPrompt / textToMessages  官方用 Jinja 渲染模板，再按 "USER:" / "ASSISTANT:" 切成多条消息，没有 system prompt
 *   extractCode                    只取第一个 ```python 代码块（ignore_multiple_calls），没闭合就补上 ```
 *   outputMessage                  执行输出包成 "Output:\n```\n...```" 作为下一条用户消息，不截断、不折叠
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TaskBrief } from "../../sandbox/appworld/client.js";

/** agent/prompts/：src/harness/agents/ 和编译后的 dist/harness/agents/ 都在 agent/ 下三层 */
export const PROMPTS = fileURLToPath(new URL("../../../prompts/", import.meta.url));
export const readPrompt = (name: string) => readFileSync(`${PROMPTS}${name}`, "utf-8").trimStart();
const APP_DESCRIPTIONS = readFileSync(`${PROMPTS}appworld/app_descriptions.json`, "utf-8");

export interface PromptMessage { role: "user" | "assistant"; content: string }

/** 官方用 Jinja 渲染，模板里只有 {{ main_user.x }}、{{ app_descriptions }}、{{ instruction }} 三种变量 */
export function renderPrompt(brief: TaskBrief, instruction: string, template: string): string {
  const vars: Record<string, string> = {
    "main_user.first_name": brief.supervisor.first_name, "main_user.last_name": brief.supervisor.last_name,
    "main_user.email": brief.supervisor.email, "main_user.phone_number": brief.supervisor.phone_number,
    app_descriptions: APP_DESCRIPTIONS, instruction,
  };
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) => {
    if (!(k in vars)) throw new Error(`prompt variable missing: ${k}`);
    return vars[k];
  }) + "\n\n";
}

/** 官方 text_to_messages：按 "USER:\n" / "ASSISTANT:\n" 切成消息，内容原样保留（含结尾空行） */
export function textToMessages(text: string): PromptMessage[] {
  const out: PromptMessage[] = [];
  let lastStart = 0;
  for (const m of text.matchAll(/(USER|ASSISTANT|SYSTEM):\n/gi)) {
    if (!out.length && m.index !== 0) throw new Error(`Start of the prompt has no assigned role: ${text.slice(0, m.index)}`);
    if (out.length) out[out.length - 1].content = text.slice(lastStart, m.index);
    const role = m[1].toLowerCase();
    if (role === "system") throw new Error("system messages are not used by this prompt");
    out.push({ role: role as PromptMessage["role"], content: "" });
    lastStart = m.index! + m[0].length;
  }
  out[out.length - 1].content = text.slice(lastStart);
  return out;
}

/** 全部提示词消息；最后一条是题目 */
export const promptMessages = (brief: TaskBrief, instruction: string, template: string) =>
  textToMessages(renderPrompt(brief, instruction, template));

/**
 * 官方 extract_code_and_fix_content（ignore_multiple_calls=True）：
 * 取第一个完整的 ```python 代码块，回复截到它结束为止；没有完整的块时，取结尾没闭合的那块并补上 ```。
 */
export function extractCode(text: string): { code: string; content: string } {
  const full = /```python\n(.*?)```/s.exec(text);
  if (full) return { code: full[1].trim(), content: text.slice(0, full.index + full[0].length) };
  const partial = /.*```python\n(.*)/s.exec(text);
  if (!partial) return { code: "", content: text };
  return { code: partial[1].trim(), content: `${text.endsWith("\n") ? text : `${text}\n`}\`\`\`` };
}

/** 官方把执行输出包成的用户消息 */
export function outputMessage(output: string): string {
  return `Output:\n\`\`\`\n${output}${output.endsWith("\n") ? "" : "\n"}\`\`\`\n\n`;
}

/** 回复里代码块之前的那段话（前端和记录里当作“模型说的话”） */
export const proseOf = (text: string) => text.replace(/```python\n[\s\S]*?(```|$)/g, "").trim();

