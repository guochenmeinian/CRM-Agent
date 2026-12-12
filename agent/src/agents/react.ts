/**
 * 代码 agent：照搬 AppWorld 官方的 ReAct Code Agent（experiments/code/simplified/react_code_agent.py）。
 *
 *   提示词  prompts/appworld/react_code_agent.txt，官方 experiments/prompts/react_code_agent/instructions.txt 原文，
 *           没有 system prompt，整段按 "USER:" / "ASSISTANT:" 切成多条消息：开头的说明、一整道示范题、注意事项，
 *           最后一条是真正的题目。
 *   应用说明 prompts/appworld/app_descriptions.json，官方 task.app_descriptions 按 json.dumps(indent=1) 生成的原文。
 *   一步    模型回一段话，里面一个 ```python 代码块；只执行第一个代码块（ignore_multiple_calls），后面的文字丢掉；
 *           输出原样包成 "Output:\n```\n...```" 作为下一条用户消息。不截断，不折叠。
 *   结束    交卷（task_completed）或 50 步。
 *
 * 评测时作为基线（--agent react），和我们的执行 agent（agents/data.ts）在同一批题上对比。模板渲染、取代码块这些工具函数两边共用。
 *
 * 来源：github.com/StonyBrookNLP/appworld @ 42b5bcf，Apache-2.0（prompts/appworld/LICENSE）。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TaskBrief } from "../sandbox/appworld/client.js";
import type { ActFn } from "../harness/loop.js";

/** src/ 和编译后的 dist/ 都在 agent/ 下一层 */
export const PROMPTS = fileURLToPath(new URL("../../prompts/", import.meta.url));
const DIR = `${PROMPTS}appworld/`;
const TEMPLATE = readFileSync(`${DIR}react_code_agent.txt`, "utf-8").trimStart();
const APP_DESCRIPTIONS = readFileSync(`${DIR}app_descriptions.json`, "utf-8");

export interface PromptMessage { role: "user" | "assistant"; content: string }

/** 官方用 Jinja 渲染，模板里只有 {{ main_user.x }}、{{ app_descriptions }}、{{ instruction }} 三种变量 */
export function renderPrompt(brief: TaskBrief, instruction: string, template = TEMPLATE): string {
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
export const promptMessages = (brief: TaskBrief, instruction: string, template = TEMPLATE) =>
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

/**
 * 官方 agent 的一步：取第一个代码块执行（没有代码也执行空字符串），输出作为下一条消息；交卷（terminate）就结束。
 */
export const reactAct = (): ActFn => async (reply, { call }) => {
  const { code, content } = extractCode(reply);
  const r = await call("execute", { code });
  return { content: `${content}\n\n`, ...(r.terminate ? { done: true } : { next: outputMessage(r.text) }) };
};
