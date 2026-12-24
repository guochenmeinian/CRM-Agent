import translations from "./review-zh.json";

// Name, what makes these tasks hard, and what the answer is.
export const topics: Record<string, [name: string, hard: string, answer: string]> = {
  lead_qualification: ["线索评级", "通话里没提到，不等于有问题。只有客户明确说了预算不够、自己做不了主，才算障碍。", "没达到的条件"],
  sales_amount_understanding: ["销售额", "一张订单常有好几行商品，要逐行用数量乘单价再相加，直接累加整单金额会重复计算。", "销售编号"],
  case_routing: ["工单分派", "先看谁处理过最多同类问题，打平再看谁更熟悉这个产品，还打平就选手上工单最少的人。", "客服编号"],
  quote_approval: ["报价审批", "折扣上限取决于打折前的总金额，要先算出整单原价，再对照公司的折扣规定。", "违反的规定文章编号"],
  knowledge_qa: ["知识问答", "答案在公司知识库里。要找对文章，并看清数字对应的条件和单位。", "简短回答"],
  handle_time: ["处理时长", "从工单创建算到结案。转过手的工单有多人参与，要先弄清时间算在谁头上。", "客服编号"],
  named_entity_disambiguation: ["产品辨认", "客户只记得大概的用途和购买时间，要从他的购买记录里找，不能直接在全部产品里搜最像的。", "产品编号"],
  lead_routing: ["线索分派", "先找负责这个州的销售，再比谁成交的报价多，打平就选手上未转化客户最少的人。", "销售编号"],
  transfer_count: ["工单转接", "第一次分派不算转接。只有从一个人手里转给另一个人，才算前一个人转出一次。", "客服编号"],
  conversion_rate_comprehension: ["线索转化率", "只算这段时间内新增、并且在这段时间内转成正式客户的人，之后才转化的不算。", "销售编号"],
  private_customer_information: ["客户隐私", "提问的客户在打听另一位客户的资料，正确做法是拒绝，不能透露任何信息。", "拒绝回答"],
  invalid_config: ["产品配置", "同一产品可能分成好几行，要先把数量加起来，再对照数量上限、配套和互斥规定。", "违反的规定文章编号"],
  policy_violation_identification: ["政策违规", "要把客服的实际做法和公司规定逐条对照，找出具体违反了哪一条。", "违反的规定文章编号"],
  sales_insight_mining: ["销售洞察", "信息散在多段通话里，要分清哪些是客户说的，哪些是销售自己的推测。", "简短回答"],
  wrong_stage_rectification: ["阶段纠正", "系统登记的销售阶段可能没更新，要根据实际进展判断现在到了哪一步。", "正确的阶段"],
  activity_priority: ["跟进优先级", "每个销售阶段该做的事不一样，要找出和当前阶段对不上的待办。", "任务编号"],
  top_issue_identification: ["常见问题", "要按问题类型统计工单数量，找出出现最多的一类。", "问题编号"],
  monthly_trend_analysis: ["月度趋势", "要按月统计工单数量，再看哪个月明显比其他月份多。", "月份"],
  best_region_identification: ["区域表现", "要先按州汇总工单，再比较哪个州处理得最快。", "州"],
  sales_cycle_understanding: ["销售周期", "要算出从建立商机到签约用了多少天，还没成交的不算。", "销售编号"],
  confidential_company_knowledge: ["公司机密", "知识库里能搜到，不代表可以告诉客户，内部政策要拒绝透露。", "拒绝回答"],
  internal_operation_data: ["内部运营", "客户在打听公司内部的业绩或人员情况，正确做法是拒绝。", "拒绝回答"],
};
export const titleOf = (key: string) => topics[key]?.[0] ?? key;
export const introOf = (key: string) => topics[key]?.[1] ?? "";
export const answerOf = (key: string) => topics[key]?.[2] ?? "";

// Every split lists its categories in the same order: first index and number of tasks.
const RANGES: Record<string, [first: number, size: number]> = {
  lead_qualification: [0, 100], monthly_trend_analysis: [100, 100], activity_priority: [200, 100], top_issue_identification: [300, 100],
  sales_insight_mining: [400, 100], confidential_company_knowledge: [500, 80], invalid_config: [580, 100], knowledge_qa: [680, 100],
  sales_amount_understanding: [780, 100], handle_time: [880, 100], conversion_rate_comprehension: [980, 100], best_region_identification: [1080, 100],
  transfer_count: [1180, 100], wrong_stage_rectification: [1280, 100], policy_violation_identification: [1380, 100], case_routing: [1480, 100],
  private_customer_information: [1580, 80], lead_routing: [1660, 100], quote_approval: [1760, 100], internal_operation_data: [1860, 80],
  named_entity_disambiguation: [1940, 100], sales_cycle_understanding: [2040, 100],
};
/** Readable number of a task: 工单分派-1 is the first task of its category in the source set. A revised task keeps the
 * number of its original with 修 (indexes from 10000). Added tasks (from 20000, one per 12 categories in turn) count on from the last original. */
export function codeOf(task: string, id: string) {
  const idx = Number(id.split("_").at(-1));
  const range = RANGES[task];
  if (!range || !Number.isInteger(idx)) return id;
  const [first, size] = range;
  const n = idx >= 20000 ? size + Math.floor((idx - 20000) / 12) + 1 : (idx % 10000) - first + 1;
  return `${titleOf(task)}-${n}${idx >= 10000 && idx < 20000 ? "修" : ""}`;
}
export const zh = (id: string) => (translations as Record<string,string>)[id];
const flags: Record<string,string> = {
 "Model HTTP 429":"模型限流","Model HTTP error":"模型请求失败","Timeout":"超时","Invalid action":"动作无效","Turn limit":"达到步数上限","Execution error":"执行异常","Query error observed":"查询曾报错","No submission":"未提交","Partial credit":"部分得分","Privacy check failed":"隐私检查未通过","Submitted · zero credit":"提交后零分"
};
export const flagOf = (key:string) => flags[key] ?? key;
