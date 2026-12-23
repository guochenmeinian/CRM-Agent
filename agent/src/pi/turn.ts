import type { AssistantMessage } from "@earendil-works/pi-ai";

type Decision =
  | { kind: "tools" }
  | { kind: "end" }
  | { kind: "retry"; reason: string; reminder: string }
  | { kind: "respond"; content: string };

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
  return { kind: "respond", content: text };
}
