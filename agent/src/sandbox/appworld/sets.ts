/**
 * 实验的三套题（设计见 docs/harness-design.md），按场景选（一个场景 3 个变体一起进同一套），每套按难度分层：
 *
 *   learn    train 里 10 个场景 30 题    训练集固定抽样，用来归纳失败原因
 *   holdout  dev 里 5 个场景 15 题       开发变体时逐轮对比效果
 *   test     test_normal 20 个场景 60 题  定稿测试集，开发中不看
 *
 * 选法：每个难度内把场景按题号哈希排序，依次挑；有标准解法里的应用列表时，先挑能覆盖还没出现过的应用的场景，
 * 避免一套题全是 Spotify。只依赖题号和题目数据，同一份数据每次选出同样的题。
 * 三套来自不同划分，互不重叠。
 */
import { scenarioOf, type AppWorldTask, type AppWorldTasks, type Split } from "./tasks.js";

export interface SetSpec {
  split: Split;
  /** 难度 → 选几个场景 */
  perDifficulty: Record<number, number>;
  about: string;
}

export const SETS = {
  learn: { split: "train", perDifficulty: { 1: 4, 2: 4, 3: 2 }, about: "训练集固定抽样" },
  holdout: { split: "dev", perDifficulty: { 1: 2, 2: 2, 3: 1 }, about: "开发期变体对比" },
  test: { split: "test_normal", perDifficulty: { 1: 7, 2: 6, 3: 7 }, about: "留出测试集" },
} as const satisfies Record<string, SetSpec>;

export type SetName = keyof typeof SETS;
export const SET_NAMES = Object.keys(SETS) as SetName[];
export const isSet = (s: string): s is SetName => s in SETS;

const hash = (s: string) => [...s].reduce((a, c) => (Math.imul(a, 31) + c.charCodeAt(0)) >>> 0, 7);

export function pickSet(bank: AppWorldTasks, name: SetName): AppWorldTask[] {
  const spec: SetSpec = SETS[name];
  const byScenario = new Map<string, AppWorldTask[]>();
  for (const t of bank.list(spec.split)) byScenario.set(scenarioOf(t.task_id), [...(byScenario.get(scenarioOf(t.task_id)) ?? []), t]);
  const out: AppWorldTask[] = [];
  const seen = new Set<string>();
  const appsOf = (s: string) => (byScenario.get(s)![0].apps ?? []).filter((a) => a !== "supervisor" && a !== "api_docs");
  for (const [d, k] of Object.entries(spec.perDifficulty)) {
    const left = [...byScenario.keys()]
      .filter((s) => byScenario.get(s)![0].difficulty === Number(d))
      .sort((a, b) => hash(a) - hash(b) || a.localeCompare(b));
    if (left.length < k) throw new Error(`${name}: ${spec.split} 里难度 ${d} 只有 ${left.length} 个场景，要 ${k} 个`);
    for (let i = 0; i < k; i++) {
      const j = Math.max(0, left.findIndex((s) => appsOf(s).some((a) => !seen.has(a))));
      const [s] = left.splice(j, 1);
      appsOf(s).forEach((a) => seen.add(a));
      out.push(...byScenario.get(s)!.sort((a, b) => a.task_id.localeCompare(b.task_id)));
    }
  }
  return out;
}
