/**
 * One Langfuse observation per graph node. Spans hold sizes and outcomes, never rows, messages or credentials.
 *
 *   agent   → generation (model name, token usage)
 *   tools   → tool, named SOQL / SOSL or the tools called (ok, result length, error code)
 *   guard / respond → span (WARNING when the action was rejected)
 */
import { attrs, fail, inSpan } from "../obs/trace.js";
import { toolName } from "./actions.js";
import type { GraphState, GraphUpdate } from "./graph.js";

export function traced(
  name: "agent" | "guard" | "tools" | "respond",
  model: string,
  node: (s: GraphState) => Promise<GraphUpdate>,
) {
  return (s: GraphState) => {
    const tool = name === "tools" && s.action ? toolName(s.action) : undefined;
    const step = s.steps + (name === "agent" ? 1 : 0);
    const input = attrs({
      "langfuse.observation.type": name === "agent" ? "generation" : tool ? "tool" : "span",
      "langfuse.observation.metadata.node": name,
      "langfuse.observation.metadata.step": step,
      "langfuse.observation.model.name": name === "agent" ? model : undefined,
      "langfuse.observation.input": { messages: s.messages.length, step, tool, action: s.action?.name },
    });
    return inSpan(tool ?? name, input, async (span) => {
      const update = await node(s);
      const usage = update.usage?.[0];
      const calls = update.calls ?? [];
      const failed = calls.find((c) => !c.ok);
      const rejected = name === "guard" && Boolean(update.end);
      span.setAttributes(
        attrs({
          "langfuse.observation.usage_details": usage && {
            input: usage.prompt,
            output: usage.output,
            total: usage.prompt + usage.output,
            cached_tokens: usage.cache_read,
          },
          "langfuse.observation.output": {
            action: update.action?.name,
            done: update.done,
            ok: calls.length ? !failed : undefined,
            calls: calls.length || undefined,
            resultChars: calls.length ? calls.reduce((n, c) => n + c.result.length, 0) : undefined,
            rejected: rejected || undefined,
            errorCode: failed?.result.match(/\b[A-Z]+_[A-Z_]+(?=:)/)?.[0],
          },
        }),
      );
      if (failed) fail(span, `${tool} failed`);
      if (rejected) span.setAttribute("langfuse.observation.level", "WARNING");
      return update;
    });
  };
}
