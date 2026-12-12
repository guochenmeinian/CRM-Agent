/** 沙盒层和 harness 之间共用的类型 */

export type Emit = (event: Record<string, unknown>) => void;

export interface ToolResult {
  ok: boolean;
  text: string;
  /** true = 这次调用之后本轮结束（例如代码里已经交卷） */
  terminate?: boolean;
}

export interface ToolCall {
  seq: number; turn: number; tool: string; args: Record<string, unknown>; ok: boolean; ms: number; result: string;
}

/** 一条判分检查 */
export interface Check {
  name: string;
  passed: boolean;
  /** 没通过时的说明（AppWorld 测试的 traceback） */
  detail?: string;
}
