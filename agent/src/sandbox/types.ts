export type Row = Record<string, unknown>;

export interface ToolCall {
  lineage?: import("../agent/tools/datasets.js").Lineage;
  seq: number;
  turn: number;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  ms: number;
  result: string;
}

export type Emit = (event: Record<string, unknown>) => void;
