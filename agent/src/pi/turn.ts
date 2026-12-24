import type { AssistantMessage } from "@earendil-works/pi-ai";

type Decision =
  | { kind: "tools" }
  | { kind: "end" }
  | { kind: "retry"; reason: string; reminder: string }
  | { kind: "respond"; content: string };

/** Some models write a tool call as text when tools are switched off, e.g. DeepSeek's <｜DSML｜ calls>. */
const CALL_AS_TEXT = /<[｜|]\s*DSML\s*[｜|]|^\s*<(?:tool_calls?|function_calls?|invoke)\b/im;

/** Sent with the last request of the budget only. Without it the model does not know that its tools are off. */
export const LAST_CALL = "No tool calls are left. Reply now with your final answer in plain text, based on the evidence above. If the evidence is not sufficient, give the best supported answer in the requested format.";

/** Pi dispatches native calls and rejects truncated arguments before finishTurn.
 * Only a complete text response may reach the CRM environment. */
export function decideTurn(message: Pick<AssistantMessage, "stopReason" | "content">): Decision {
  const { stopReason, content } = message;
  if (stopReason === "error" || stopReason === "aborted") return { kind: "end" };
  if (content.some(block => block.type === "toolCall")) return { kind: "tools" };
  if (stopReason === "length") {
    return {
      kind: "retry", reason: "Truncated response",
      reminder: "The response was cut off. Give a shorter, complete reply using the available evidence.",
    };
  }
  const text = content.map(block => block.type === "text" ? block.text : "").join("").trim();
  if (stopReason !== "stop" || !text) {
    return {
      kind: "retry", reason: stopReason === "stop" ? "Empty response" : "Incomplete response",
      reminder: "No complete reply was received. Call an available tool or reply directly in plain text.",
    };
  }
  if (CALL_AS_TEXT.test(text)) {
    return {
      kind: "retry", reason: "Tool call written as text",
      reminder: "That tool call was written as text and did not run. Use a native function call or reply directly in plain text.",
    };
  }
  return { kind: "respond", content: text };
}
