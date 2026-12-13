/**
 * 怎么结束：回复里没有代码块就是最后的答复，<output> 给评测、<message> 给人看。
 */
export interface Final { output: string; message: string }

/** 最后的答复 → 两段；没写标签时整段当作 message */
export function parseFinal(text: string): Final {
  const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)(?:</${name}>|$)`).exec(text)?.[1].trim();
  const output = tag("output");
  const message = tag("message");
  if (output === undefined && message === undefined) return { output: "", message: text.trim() };
  return { output: output ?? "", message: message ?? "" };
}

/**
 * <output> 的文字 → 交给判分的值：等同于模型调 complete_task(answer=...) 时传的参数。
 * 空 = None；是合法 JSON（数字、带引号的字符串、列表、null）就按 JSON 取；否则就是那段字符串。
 * 官方判分会再做一次归一化（answer_to_text：去引号、"7909.0" 和 7909 视为相同、文字数字转数字）。
 */
export function answerValue(output: string): unknown {
  const t = output.trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { return t; }
}
