export type Row = Record<string, unknown>;

export interface ToolCall {
  seq: number;
  turn: number;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  ms: number;
  result: string;
}

export type Emit = (event: Record<string, unknown>) => void;
