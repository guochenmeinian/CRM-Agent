/* AppWorld 单元测试的断言信息解析。没通过时 detail 是“测试代码 ---------- AssertionError: …”：
 *   37.0 == 98                                  左边是 agent 做出来的，右边是应该的
 *   [..] == [..]  In left but not right: [..]   列表不一致：多了哪些、少了哪些
 *   175 in [..]                                 这个值不该出现 */

export type Parsed =
  | { kind: "eq"; actual: string; expected: string; extra: string[] | null; missing: string[] | null;
      original: [string, string] | null }   // 比较前的原值（答案比较会先转小写、按逗号拆开）
  | { kind: "in"; item: string; allowed: string[] };

const ITEM = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|([^,\s\[\]][^,\]]*)/g;
export function items(list: string): string[] {
  const out: string[] = [];
  for (const m of list.trim().replace(/^\[|\]$/g, "").matchAll(ITEM)) out.push((m[1] ?? m[2] ?? m[3] ?? "").trim());
  return out;
}
const section = (msg: string, head: string) => {
  const m = msg.match(new RegExp(`${head}:\\s*\\n(\\[[\\s\\S]*?\\])`));
  return m ? items(m[1]) : null;
};

function originalOf(msg: string): [string, string] | null {
  const m = msg.match(/Original values:\s*\n([\s\S]*)$/);
  if (!m) return null;
  const parts = m[1].trim().split(/\s+==\s+/);
  return parts.length === 2 ? [parts[0].trim(), parts[1].trim()] : null;
}

/** 答案比较的原值是按逗号拆开的列表，拼回交上去的那一串 */
export function originalAnswer(p: Parsed | null): string {
  if (!p || p.kind !== "eq") return "";
  const raw = p.original?.[0] ?? p.actual;
  return raw.startsWith("[") ? items(raw).join(", ") : raw;
}

/**
 * 断言两边谁是 agent 的：看测试代码里 test.case(第一个参数, "==", …)。
 * 第一个参数是标准数据（ground_truth、private_data、public_data）或字面量时，左边是应为、右边是实际，要对调。
 * 例：test.case(added_transaction.amount, "==", private_data.grocery_cost) 左边是实际；
 *     test.case(ground_truth_song_titles, "==", predicted_song_titles) 左边是应为。
 */
function leftIsExpected(code: string): boolean {
  const m = code.match(/test\.case\(\s*([^,]+?)\s*,\s*["']==["']/);
  if (!m) return false;
  return /ground_truth|private_data|public_data|expected/.test(m[1]) || /^[\d\[{("'-]/.test(m[1]);
}

/** leftExpected：后端读 evaluation.py 得出的（详情里的测试代码常被截断，看不到参数）；没给时才看详情里的代码 */
export function parseAssert(detail?: string, leftExpected?: boolean): Parsed | null {
  const p = parseRaw(detail);
  if (!p || p.kind !== "eq" || !(leftExpected ?? leftIsExpected(detail!.split("----------")[0]))) return p;
  return { kind: "eq", actual: p.expected, expected: p.actual, extra: p.missing, missing: p.extra,
    original: p.original ? [p.original[1], p.original[0]] : null };
}

function parseRaw(detail?: string): Parsed | null {
  if (!detail) return null;
  const msg = (detail.split("----------")[1] ?? detail).replace(/^\s*AssertionError:\s*/, "").trim();
  const top = msg.split(/\n\s*\n/)[0].trim();
  const inM = top.match(/^([\s\S]+?)\s+in\s+(\[[\s\S]*\])$/);
  if (inM) return { kind: "in", item: inM[1].trim(), allowed: items(inM[2]) };
  const eq = top.split(/\s+==\s+/);
  if (eq.length === 2) {
    return { kind: "eq", actual: eq[0].trim(), expected: eq[1].trim(),
      extra: section(msg, "In left but not right"), missing: section(msg, "In right but not left"), original: originalOf(msg) };
  }
  return null;
}


export const normName = (name: string) => name.replace(/\s+/g, " ").trim();
