/**
 * 执行 agent 的变体：评测用 --agent <名字> 选，同一套题上逐层对比（设计见 docs/harness-design.md）。
 *
 *   official         AppWorld 官方 ReAct Code Agent 原样（官方提示词，代码里调 complete_task 交卷）。基线
 *   react            改交互和交卷方式：回复 <output>/<message> 结束，经评测适配器交卷。默认，之后的变体都这样交卷
 *   plan             规划 agent 写任务说明，只读子任务分给几个子 agent 并行查，结果表交给最后一个子 agent 做修改和答复
 *
 * 对话里调度 agent（orchestrator/）把任务交给选中的执行 agent。
 */
export const AGENTS = {
  official: { about: "AppWorld 官方 ReAct Code Agent 原样", official: true, plan: false },
  react: { about: "ReAct，回复 <output>/<message> 结束，经评测适配器交卷", official: false, plan: false },
  plan: { about: "规划 agent 写说明，子 agent 并行查询，最后一个子 agent 修改和答复", official: false, plan: true },
} as const;

export type AgentName = keyof typeof AGENTS;
export const DEFAULT_AGENT: AgentName = "react";
export const AGENT_NAMES = Object.keys(AGENTS) as AgentName[];
export const isAgent = (s: string): s is AgentName => s in AGENTS;
