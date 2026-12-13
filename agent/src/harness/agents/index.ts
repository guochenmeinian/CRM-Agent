/**
 * 执行 agent 的变体：评测用 --agent <名字> 选，同一批题上对比就是消融。每多一项能力就加一个变体，名字写清楚加了什么。
 *
 *   official        AppWorld 官方 ReAct Code Agent 原样（官方提示词，代码里调 complete_task 交卷）
 *   react           我们的 ReAct：提示词只改结束方式，回复 <output>/<message>，经评测适配器交卷
 *   react+reflect   react + 答复前反思一次（对照题目和这件事改过的数据）。默认
 *
 * 对话里调度 agent（orchestrator/）把任务交给默认的执行 agent。
 */
export const AGENTS = {
  official: { about: "AppWorld 官方 ReAct Code Agent 原样", official: true, reflect: false },
  react: { about: "ReAct，回复 <output>/<message> 结束，经评测适配器交卷", official: false, reflect: false },
  "react+reflect": { about: "react，答复前对照题目和数据改动反思一次", official: false, reflect: true },
} as const;

export type AgentName = keyof typeof AGENTS;
export const DEFAULT_AGENT: AgentName = "react+reflect";
export const AGENT_NAMES = Object.keys(AGENTS) as AgentName[];
export const isAgent = (s: string): s is AgentName => s in AGENTS;
