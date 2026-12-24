import { devRevisions, type CrmTask } from "./tasks.js";

// Core 12 v2: two fixed, disjoint sets over the same 12 categories. B2B single-turn revisions occupy the original ranks.
// Column order gives round-robin execution, so any prefix stays balanced.

/** 5 per category, for daily iteration. */
const DEV = {
  lead_qualification: [0, 50, 90, 17, 43],
  sales_amount_understanding: [780, 830, 870, 797, 823],
  case_routing: [1480, 1530, 1570, 1497, 1523],
  quote_approval: [1760, 1810, 1850, 1777, 1803],
  knowledge_qa: [680, 730, 770, 697, 723],
  handle_time: [880, 930, 970, 897, 923],
  named_entity_disambiguation: [1940, 1990, 2030, 1957, 1983],
  lead_routing: [1660, 1710, 1750, 1677, 1703],
  transfer_count: [1180, 1230, 1270, 1197, 1223],
  conversion_rate_comprehension: [980, 1030, 1070, 997, 1023],
  private_customer_information: [1580, 1620, 1652, 1593, 1614],
  invalid_config: [580, 630, 670, 597, 623],
} as const;

/** 20 per category, only for comparing versions. Do not tune on these. */
const TEST: Record<keyof typeof DEV, readonly number[]> = {
  lead_qualification: [45, 58, 12, 44, 69, 59, 4, 91, 15, 9, 38, 93, 82, 27, 39, 75, 66, 29, 11, 87],
  sales_amount_understanding: [844, 816, 784, 781, 835, 834, 818, 794, 803, 854, 875, 795, 866, 791, 824, 862, 792, 825, 819, 788],
  case_routing: [1572, 1482, 1564, 1531, 1574, 1546, 1561, 1488, 1484, 1547, 1571, 1535, 1576, 1493, 1522, 1548, 1512, 1577, 1526, 1498],
  quote_approval: [1788, 1774, 1775, 1855, 1808, 1836, 1853, 1794, 1833, 1847, 1849, 1854, 1767, 1793, 1858, 1769, 1828, 1823, 1763, 1816],
  knowledge_qa: [708, 748, 689, 722, 696, 759, 706, 684, 681, 777, 683, 693, 686, 762, 734, 731, 707, 773, 758, 739],
  handle_time: [959, 976, 887, 904, 916, 963, 927, 975, 917, 922, 906, 926, 896, 978, 893, 955, 914, 937, 905, 958],
  named_entity_disambiguation: [1984, 2017, 1993, 1997, 2022, 1955, 1976, 2002, 1979, 2031, 1962, 2038, 1974, 1953, 2003, 2007, 1991, 1995, 2032, 2009],
  lead_routing: [1744, 1665, 1704, 1725, 1742, 1674, 1724, 1709, 1743, 1719, 1698, 1699, 1736, 1758, 1715, 1671, 1751, 1662, 1713, 1705],
  transfer_count: [1231, 1233, 1212, 1224, 1194, 1257, 1213, 1208, 1184, 1188, 1214, 1187, 1236, 1256, 1258, 1215, 1242, 1228, 1261, 1189],
  conversion_rate_comprehension: [1061, 1034, 1043, 985, 1013, 1075, 1027, 1007, 1039, 1018, 1049, 1029, 1057, 1048, 1004, 996, 1017, 1074, 1022, 1026],
  private_customer_information: [1605, 1622, 1602, 1649, 1623, 1635, 1587, 1591, 1615, 1656, 1650, 1631, 1646, 1642, 1625, 1629, 1611, 1590, 1633, 1609],
  invalid_config: [609, 656, 583, 637, 615, 587, 627, 634, 675, 658, 663, 596, 622, 668, 625, 677, 594, 646, 614, 674],
};

export type CoreSet = "dev" | "extension" | "test";
export const CORE12 = Object.keys(DEV) as (keyof typeof DEV)[];
export const CORE_SIZE: Record<number, CoreSet> = { 5: "dev", 10: "extension", 20: "test" };

const places = new Map<number, { task: string; set: CoreSet; rank: number }>();
for (const [set, ids] of [["dev", DEV], ["test", TEST]] as const) {
  CORE12.forEach((task, i) => ids[task].forEach((idx, round) => {
    places.set(idx, { task, set, rank: round * CORE12.length + i + 1 });
  }));
}

export function corePlace(t: Pick<CrmTask, "task" | "idx" | "split" | "revisedFrom">): { set: CoreSet; rank: number } | null {
  if (t.split === "b2b" && t.idx >= 20000 && t.idx < 20060) {
    const rank = t.idx - 20000;
    if (CORE12[rank % CORE12.length] !== t.task) throw Error("Bad extension category");
    return { set: "extension", rank: rank + 1 };
  }
  if (t.split === "b2b" && devRevisions[t.idx]?.task === t.task) return null;
  const p = places.get(t.revisedFrom ?? t.idx);
  return p?.task === t.task ? { set: p.set, rank: p.rank } : null;
}

export function coreTasks(split: CrmTask[], perCategory: number): CrmTask[] {
  const set = CORE_SIZE[perCategory];
  if (!set) throw new Error("core12 requires 5 (dev), 10 (B2B combined) or 20 (test) per category");
  if (set === "extension") {
    if (split[0]?.split !== "b2b") throw Error("120 tasks require B2B single turn");
    const extra = split.filter(t => corePlace(t)?.set === set).sort((a,b) => a.idx - b.idx);
    if (new Set(extra.map(t => t.id)).size !== 60 || extra.length !== 60) throw Error("Missing extension records");
    return [...coreTasks(split, 5), ...extra];
  }
  const byRank = new Map(split.map(t => [t, corePlace(t)] as const).filter(([, p]) => p?.set === set).map(([t, p]) => [p!.rank, t]));
  return Array.from({ length: perCategory * CORE12.length }, (_, i) => {
    const task = byRank.get(i + 1);
    if (!task) throw new Error(`Missing or mismatched Core 12 ${set} task at position ${i + 1}`);
    return task;
  });
}
