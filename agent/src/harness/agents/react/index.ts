/**
 * react：我们的 ReAct 执行 agent。写代码那部分和 official 一样，区别在怎么结束：
 *   提示词  prompts/react.txt，由官方模板改出来，只改两处——示范题最后一步不调 complete_task，改成回复
 *           <output>23</output><message>…</message>；注意事项 D 换成这套结束格式。其余一字不差（测试逐条对比）。
 *   一步    回复里有 ```python 代码块就执行第一个，输出作为下一条消息。
 *   结束    回复里没有代码块 = 最后的答复（finish.ts）。评测时 <output> 由 episode.submit 写进当前任务再判分。
 * 不需要知道 active task / complete_task 这些 AppWorld 的约定，所以对话和评测用的是同一个 agent。
 */
import type { TaskBrief } from "../../../sandbox/appworld/client.js";
import type { ActFn } from "../../loop.js";
import { extractCode, outputMessage, promptMessages, readPrompt } from "../shared.js";
import { parseFinal, type Final } from "./finish.js";

export { answerValue, parseFinal, type Final } from "./finish.js";

export const REACT_TEMPLATE = readPrompt("react.txt");

export const reactMessages = (brief: TaskBrief, instruction: string) => promptMessages(brief, instruction, REACT_TEMPLATE);

export interface ReactOpts {
  /** 最后的答复 */
  onFinal: (f: Final) => void;
  /** 回复既没有代码块也没有 <output>/<message> 时不当作交卷，让它接着做，最多提醒这么多次（react 和 plan 的子 agent 都开 2 次；official 没有这一步） */
  nudges?: number;
}

export const NUDGE = "Your reply has no code block and no <output>/<message>, so nothing was done. Continue: write the next code block, "
  + "or, if you are really done, reply in the <output>/<message> format.";

export function reactAct(o: ReactOpts): ActFn {
  let nudges = o.nudges ?? 0;
  return async (reply, { call }) => {
    const { code, content } = extractCode(reply);
    if (/```python\n/.test(content)) {
      const r = await call("execute", { code });
      // 代码里自己调了 complete_task 也算结束（提示词没教，但文档里查得到）
      return { content: `${content}\n\n`, ...(r.terminate ? { done: true } : { next: outputMessage(r.text) }) };
    }
    if (nudges > 0 && !/<output>|<message>/.test(reply)) {
      nudges -= 1;
      return { next: NUDGE };
    }
    o.onFinal(parseFinal(reply));
    return { done: true };
  };
}
