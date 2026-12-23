import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Catalog } from "../agent/tools/datasets.js";

const RECENT_STEPS = 2;
const DEFAULT_BUDGET = 16_000;
export function contextBudget(raw = process.env.CRM_CONTEXT_BUDGET) {
  const n = Number(raw);
  return raw?.trim() && Number.isSafeInteger(n) && n >= 0 ? n : DEFAULT_BUDGET;
}

// A provider-independent soft threshold. Include pi's leading system message and tool declarations.
// The actual prompt token count is recorded separately from model usage.
function estimate(message: AgentMessage) {
  const payload = message.role === "system" ? message : { role: message.role, content: message.content };
  return Math.ceil(Buffer.byteLength(JSON.stringify(payload), "utf8") / 3);
}

function compact(message: AgentMessage, datasets: Catalog, now: number): AgentMessage | undefined {
  if (message.role !== "toolResult" || message.isError || message.content.length !== 1) return;
  const block = message.content[0];
  if (block.type !== "text" || block.text.length < 512) return;
  // Only replace a reversible preview. Keep errors, instructions and unbacked results intact.
  try {
    const data = JSON.parse(block.text);
    if (typeof data?.result !== "string" || !Object.hasOwn(datasets, data.result) || !Array.isArray(data.items)) return;
    const ref = datasets[data.result];
    if (!ref || ref.expires <= now || !Number.isSafeInteger(data.total)) return;
    const first = data.items[0];
    if (!first || typeof first !== "object" || Array.isArray(first)) return;
    const text = JSON.stringify({
      result: data.result,
      total: data.total,
      sampleFields: Object.keys(first).slice(0, 30),
      note: "Earlier preview omitted. Use analyze_datasets on this table for rows or aggregates. Re-query if unavailable.",
    });
    return { ...message, content: [{ type: "text", text }] };
  } catch {
    return;
  }
}

/** Build a per-request view. Never mutate pi's transcript or delete a tool-call pair. */
export function buildContext(history: AgentMessage[], datasets: Catalog, budget = contextBudget(), now = Date.now()) {
  const sizes = history.map(estimate);
  const before = sizes.reduce((a, b) => a + b, 0);
  let after = before;
  let compacted = 0;
  const messages = history.slice();
  if (budget > 0 && before > budget) {
    let keepFrom = 0;
    let seen = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].role === "assistant" && ++seen === RECENT_STEPS) {
        keepFrom = i;
        break;
      }
    }
    for (let i = 0; i < keepFrom && after > budget; i++) {
      const replacement = compact(history[i], datasets, now);
      if (!replacement) continue;
      const saved = sizes[i] - estimate(replacement);
      if (saved <= 0) continue;
      messages[i] = replacement;
      after -= saved;
      compacted++;
    }
  }
  return { messages, stats: { budget, before, after, compacted, overBudget: budget > 0 && after > budget } };
}
