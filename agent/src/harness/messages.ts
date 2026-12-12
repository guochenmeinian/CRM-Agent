/**
 * pi 的消息 → 我们存和展示的形状：文字、用量、工具调用、transcript，以及给 Langfuse 渲染的对话。
 * 都是纯函数，loop.ts 用。
 */
import type { Usage } from "../models.js";

export type AnyMsg = { role?: string; content?: unknown; usage?: Record<string, number>; toolName?: string; isError?: boolean };

/** 模型这一轮看到和说的全部内容（system prompt 单独存） */
export interface TranscriptItem {
  role: string;
  text?: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
  toolName?: string;
  isError?: boolean;
  /** 对话里是哪个 agent 的（orchestrator / data），data 的还带第几个任务 */
  agent?: string;
  task?: number;
}

/** 拼接文本块。有些 OpenAI 兼容网关在流末尾把整段文本再发一遍（"AB" + "AB"）：去掉重复块和整体重复。 */
function joinText(parts: string[]): string {
  const seen = new Set<string>();
  const kept = parts.filter((p) => { const k = p.trim(); if (!k) return true; if (seen.has(k)) return false; seen.add(k); return true; });
  const s = kept.join("");
  const t = s.trim();
  const half = t.length / 2;
  return Number.isInteger(half) && half > 0 && t.slice(0, half) === t.slice(half) ? t.slice(0, half) : s;
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return joinText(content.filter((c: { type?: string }) => c.type === "text").map((c: { text?: string }) => c.text ?? ""));
}

export function usageOf(m: AnyMsg): Usage | null {
  if (m.role !== "assistant" || !m.usage) return null;
  const u = m.usage;
  const cacheRead = u.cacheRead ?? 0;
  return { prompt: (u.input ?? 0) + cacheRead + (u.cacheWrite ?? 0), cache_read: cacheRead, output: u.output ?? 0 };
}

export const usagesOf = (messages: AnyMsg[]) => messages.map(usageOf).filter((u): u is Usage => !!u);

export const toolCallsOf = (m: AnyMsg) => (Array.isArray(m.content)
  ? m.content.filter((c: { type?: string }) => c.type === "toolCall") as Array<{ id?: string; name?: string; arguments?: unknown }>
  : []);

/** 按 toolCallId 找模型给的参数 */
export function argsOf(messages: AnyMsg[], id: string): Record<string, unknown> {
  for (let i = messages.length - 1; i >= 0; i--) {
    const c = toolCallsOf(messages[i]).find((x) => x.id === id);
    if (c) return (c.arguments ?? {}) as Record<string, unknown>;
  }
  return {};
}

export function transcriptOf(messages: AnyMsg[]): TranscriptItem[] {
  return messages.map((m) => {
    if (m.role === "assistant") {
      const calls = toolCallsOf(m).map((c) => ({ name: c.name ?? "", args: c.arguments ?? {} }));
      return { role: "assistant", text: textOf(m.content), ...(calls.length ? { toolCalls: calls } : {}) };
    }
    if (m.role === "toolResult") return { role: "tool", toolName: m.toolName, text: textOf(m.content), isError: !!m.isError };
    const text = textOf(m.content);
    // 执行输出是一条 "Output:\n```\n...```" 用户消息（官方 ReAct 的格式）：展示时当作执行结果
    const out = m.role === "user" ? /^Output:\n```\n([\s\S]*?)\n?```\n*$/.exec(text) : null;
    if (out) return { role: "tool", toolName: "execute", text: out[1] };
    // 调度 agent 收到的任务结果
    if (m.role === "user" && text.startsWith("<result")) return { role: "tool", toolName: "tasks", text: text.trim() };
    return { role: m.role ?? "unknown", text };
  });
}

export function lastAssistantText(messages: AnyMsg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && Array.isArray(m.content)) return textOf(m.content).trim();
  }
  return "";
}

/** 模型这一步看到的上下文，转成 Langfuse 能渲染的 [{role, content}]（原样的 user / assistant 消息）；每条截断，免得 trace 过大 */
export function chatOf(messages: AnyMsg[]): Array<Record<string, unknown>> {
  const cut = (t = "") => (t.length > 4000 ? `${t.slice(0, 4000)}…` : t);
  return messages.map((m) => ({ role: m.role, content: cut(textOf(m.content)) }));
}
