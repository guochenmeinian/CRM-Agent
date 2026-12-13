/**
 * react：我们的 ReAct 执行 agent。写代码那部分和 official 一样，区别在怎么结束：
 *   提示词  prompts/react.txt，由官方模板改出来，只改两处——示范题最后一步不调 complete_task，改成回复
 *           <output>23</output><message>…</message>；注意事项 D 换成这套结束格式。其余一字不差（测试逐条对比）。
 *   一步    回复里有 ```python 代码块就执行第一个，输出作为下一条消息。
 *   结束    回复里没有代码块 = 最后的答复（finish.ts）。评测时 <output> 由 episode.submit 写进当前任务再判分。
 *   反思    可选（reflect.ts）：第一次答复时先检查一遍，对了原样再答，不对接着改。
 * 不需要知道 active task / complete_task 这些 AppWorld 的约定，所以对话和评测用的是同一个 agent。
 */
import type { TableChange, TaskBrief } from "../../../sandbox/appworld/client.js";
import type { ActFn } from "../../loop.js";
import { extractCode, outputMessage, promptMessages, readPrompt } from "../shared.js";
import { parseFinal, type Final } from "./finish.js";
import { changesBrief, reflectMessage } from "./reflect.js";

export { answerValue, parseFinal, type Final } from "./finish.js";
export { changesBrief, changesSince, reflectMessage } from "./reflect.js";

export const REACT_TEMPLATE = readPrompt("react.txt");

export const reactMessages = (brief: TaskBrief, instruction: string) => promptMessages(brief, instruction, REACT_TEMPLATE);

export interface ReactOpts {
  instruction: string;
  /** 读这次改了哪些数据；给了就在第一次答复时反思一次（react+reflect），不给就不反思（react） */
  changes?: () => Promise<TableChange[]>;
  /** 最后的答复（反思之后的那一次） */
  onFinal: (f: Final) => void;
}

export function reactAct(o: ReactOpts): ActFn {
  let reflected = !o.changes;
  let ran = 0;
  return async (reply, { call }) => {
    const { code, content } = extractCode(reply);
    if (/```python\n/.test(content)) {
      ran += 1;
      const r = await call("execute", { code });
      // 代码里自己调了 complete_task 也算结束（提示词没教，但文档里查得到）
      return { content: `${content}\n\n`, ...(r.terminate ? { done: true } : { next: outputMessage(r.text) }) };
    }
    if (!reflected && ran > 0) {
      reflected = true;
      const changes = await o.changes!().catch(() => []);
      return { next: reflectMessage(o.instruction, changesBrief(changes)) };
    }
    o.onFinal(parseFinal(reply));
    return { done: true };
  };
}
