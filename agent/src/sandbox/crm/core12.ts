import type { CrmTask } from "./tasks.js";

// Core 12 v1. Each row holds the three regression cases followed by seven additions.
// All four splits share the index layout. Keep the row order for round-robin execution.
export const CORE_IDS = {
  lead_qualification: [0, 50, 90, 20, 70, 10, 30, 40, 60, 80],
  sales_amount_understanding: [780, 830, 870, 800, 850, 790, 810, 820, 840, 860],
  case_routing: [1480, 1530, 1570, 1500, 1550, 1490, 1510, 1520, 1540, 1560],
  quote_approval: [1760, 1810, 1850, 1780, 1830, 1770, 1790, 1800, 1820, 1840],
  knowledge_qa: [680, 730, 770, 700, 750, 690, 710, 720, 740, 760],
  handle_time: [880, 930, 970, 900, 950, 890, 910, 920, 940, 960],
  named_entity_disambiguation: [1940, 1990, 2030, 1960, 2010, 1950, 1970, 1980, 2000, 2020],
  lead_routing: [1660, 1710, 1750, 1680, 1730, 1670, 1690, 1700, 1720, 1740],
  transfer_count: [1180, 1230, 1270, 1200, 1250, 1190, 1210, 1220, 1240, 1260],
  conversion_rate_comprehension: [980, 1030, 1070, 1000, 1050, 990, 1010, 1020, 1040, 1060],
  private_customer_information: [1580, 1620, 1652, 1596, 1636, 1588, 1604, 1612, 1628, 1644],
  invalid_config: [580, 630, 670, 600, 650, 590, 610, 620, 640, 660],
} as const;

export const CORE12 = Object.keys(CORE_IDS) as (keyof typeof CORE_IDS)[];
const ranks = new Map<number, { task: string; rank: number }>();
CORE12.forEach((task, i) => CORE_IDS[task].forEach((idx, round) => {
  ranks.set(idx, { task, rank: round * CORE12.length + i + 1 });
}));

export function coreRank(t: Pick<CrmTask, "task" | "idx">): number | null {
  const entry = ranks.get(t.idx);
  return entry?.task === t.task ? entry.rank : null;
}

export function coreTasks(split: CrmTask[], count: number): CrmTask[] {
  if (count !== 3 && count !== 10) throw new Error("core12 requires 3 or 10 per category");
  const byRank = new Map(split.map(t => [coreRank(t), t]));
  return Array.from({ length: count * CORE12.length }, (_, i) => {
    const task = byRank.get(i + 1);
    if (!task) throw new Error(`Missing or mismatched Core 12 task at position ${i + 1}`);
    return task;
  });
}
