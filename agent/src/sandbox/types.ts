/** 沙盒层和 harness 之间共用的类型 */

export type Emit = (event: Record<string, unknown>) => void;

/** 给模型的工具定义（OpenAI function 格式），外加 harness 用的几个标记（不发给模型） */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** harness 自己的工具，不到沙盒，不需要写操作确认 */
  internal?: boolean;
  /** 调完就结束这一轮 */
  terminate?: boolean;
  /** 显式声明能否和同一步的其他调用并行；不写就按名字判断读写 */
  parallel?: boolean;
}

/** 多 agent 时这次调用是谁发起的（见 harness/loop.ts 的 Actor） */
export interface CallActor { agent: string; id: string }

export interface ToolResult {
  ok: boolean;
  text: string;
  /** true = 这次调用之后本轮结束（例如代码里已经交卷） */
  terminate?: boolean;
}

export interface ToolCall {
  seq: number; turn: number; tool: string; args: Record<string, unknown>; ok: boolean; ms: number; result: string;
  /** true = 没发到沙盒，被 harness 拦下 */
  rejected?: boolean;
  agent?: string;
  delegation?: string;
}

/** 一条判分检查 */
export interface Check {
  name: string;
  passed: boolean;
  /** 没通过时的说明（AppWorld 测试的 traceback） */
  detail?: string;
}
