/**
 * official：AppWorld 官方的 ReAct Code Agent（experiments/code/simplified/react_code_agent.py），原样照搬，作基线。
 *
 *   提示词  prompts/appworld/react_code_agent.txt，官方 experiments/prompts/react_code_agent/instructions.txt 原文，
 *           切成 23 条消息：开头的说明、一整道示范题、注意事项，最后一条是真正的题目。
 *   一步    取第一个代码块执行；没有代码块也照样执行空字符串（官方如此），输出作为下一条消息。
 *   结束    代码里调 apis.supervisor.complete_task(...) 交卷（episode 每次执行后查 /task_completed），或到 50 步。
 */
import type { TaskBrief } from "../../../sandbox/appworld/client.js";
import type { ActFn } from "../../loop.js";
import { extractCode, outputMessage, promptMessages, readPrompt } from "../shared.js";

export const OFFICIAL_TEMPLATE = readPrompt("appworld/react_code_agent.txt");

export const officialMessages = (brief: TaskBrief, instruction: string) => promptMessages(brief, instruction, OFFICIAL_TEMPLATE);

export const officialAct = (): ActFn => async (reply, { call }) => {
  const { code, content } = extractCode(reply);
  const r = await call("execute", { code });
  return { content: `${content}\n\n`, ...(r.terminate ? { done: true } : { next: outputMessage(r.text) }) };
};
