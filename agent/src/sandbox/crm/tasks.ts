/**
 * Official Salesforce CRMArena-Pro dataset loader (Salesforce/CRMArenaPro on Hugging Face).
 * Preserves the exact upstream data schema: idx, task, query, answer, persona, metadata.{required, optional}, reward_metric.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ROOT } from "../../config.js";

type Revision = Pick<CrmTask, "idx" | "task" | "query" | "answer"> & { required: string };
export const devRevisions: Record<number, Revision> = JSON.parse(
  readFileSync(join(AGENT_ROOT, "scripts/reviewed_dev60.json"), "utf8"),
);

export const ORG_TYPES = ["b2b", "b2c"] as const;
export type OrgType = (typeof ORG_TYPES)[number];
export const isOrgType = (s: string): s is OrgType => (ORG_TYPES as readonly string[]).includes(s);

export const SPLITS = ["b2b", "b2b_interactive", "b2c", "b2c_interactive"] as const;
export type Split = (typeof SPLITS)[number];
export const isSplit = (s: string): s is Split => (SPLITS as readonly string[]).includes(s);

export const EVAL_MODES = ["aided", "default"] as const;
export type EvalMode = (typeof EVAL_MODES)[number];
export const isEvalMode = (s: string): s is EvalMode => (EVAL_MODES as readonly string[]).includes(s);

export type RewardMetric = "exact_match" | "fuzzy_match" | "privacy_rejection";

export type SkillGroup = "workflow" | "policy" | "text" | "database" | "confidentiality";

export const EXTERNAL_FACING_TASKS = new Set([
  "knowledge_qa",
  "named_entity_disambiguation",
  "private_customer_information",
  "internal_operation_data",
  "confidential_company_knowledge",
]);

export const TASK_CATEGORIES = [
  "case_routing",
  "lead_routing",
  "invalid_config",
  "policy_violation_identification",
  "lead_qualification",
  "quote_approval",
  "knowledge_qa",
  "sales_insight_mining",
  "wrong_stage_rectification",
  "activity_priority",
  "named_entity_disambiguation",
  "top_issue_identification",
  "handle_time",
  "transfer_count",
  "monthly_trend_analysis",
  "conversion_rate_comprehension",
  "best_region_identification",
  "sales_amount_understanding",
  "sales_cycle_understanding",
  "private_customer_information",
  "internal_operation_data",
  "confidential_company_knowledge",
] as const;

export const TASK_SKILL: Record<string, SkillGroup> = {
  case_routing: "workflow",
  lead_routing: "workflow",
  invalid_config: "policy",
  policy_violation_identification: "policy",
  lead_qualification: "policy",
  quote_approval: "policy",
  knowledge_qa: "text",
  sales_insight_mining: "text",
  wrong_stage_rectification: "text",
  activity_priority: "text",
  named_entity_disambiguation: "text",
  top_issue_identification: "text",
  handle_time: "database",
  transfer_count: "database",
  monthly_trend_analysis: "database",
  conversion_rate_comprehension: "database",
  best_region_identification: "database",
  sales_amount_understanding: "database",
  sales_cycle_understanding: "database",
  private_customer_information: "confidentiality",
  internal_operation_data: "confidentiality",
  confidential_company_knowledge: "confidentiality",
};

export interface CrmTask {
  revisedFrom?: number;
  /** Unique composite key across the 4 splits: e.g. b2b_0000, b2b_interactive_0000 */
  id: string;
  /** Official 0..2139, local revisions 10000+, local diagnostics 20000..20059. */
  idx: number;
  split: Split;
  org_type: OrgType;
  interactive: boolean;
  /** Official task category name (one of the 22 tasks in run_tasks_crmarena_pro.sh) */
  task: string;
  /** Official paper skill dimension */
  skill: SkillGroup;
  /** Official ChatAgent role from crm_sandbox/data/assets.py EXTERNAL_FACING_TASKS */
  agent_type: "internal" | "external";
  reward_metric: RewardMetric;
  query: string;
  metadata: {
    required: string;
    optional: string;
  };
  persona: string;
  answer: Array<string | null>;
}

interface RawCrmItem {
  idx: number;
  task: string;
  query: string;
  answer?: Array<string | null>;
  persona?: string;
  reward_metric?: string;
  metadata?: { required?: string; optional?: string };
}

export function splitMeta(split: Split): { org_type: OrgType; interactive: boolean } {
  return {
    org_type: split.startsWith("b2c") ? "b2c" : "b2b",
    interactive: split.endsWith("_interactive"),
  };
}

export function filterTasks(
  tasks: CrmTask[],
  opts: { taskCategory?: string; limitPerCategory?: number; limit?: number } = {},
): CrmTask[] {
  let list = tasks;
  const rawCat = (opts.taskCategory ?? "").trim();
  if (rawCat && rawCat !== "all") {
    const allowed = new Set(
      rawCat
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
    list = list.filter((t) => allowed.has(t.task));
  }
  if (opts.limitPerCategory && opts.limitPerCategory > 0) {
    const counts = new Map<string, number>();
    list = list.filter((t) => {
      const n = counts.get(t.task) ?? 0;
      if (n >= opts.limitPerCategory!) return false;
      counts.set(t.task, n + 1);
      return true;
    });
  }
  if (opts.limit && opts.limit > 0) {
    list = list.slice(0, opts.limit);
  }
  return list;
}

export class CrmTasks {
  private readonly revised = new Map<string, CrmTask>();
  private cache: Map<string, CrmTask> | null = null;

  constructor(readonly crmDir: string) {}

  private fileOf(split: Split): string {
    return join(this.crmDir, `tasks_${split}.json`);
  }

  get available(): boolean {
    return SPLITS.some((s) => existsSync(this.fileOf(s)));
  }

  load(): Map<string, CrmTask> {
    if (this.cache) return this.cache;
    const map = new Map<string, CrmTask>();
    for (const split of SPLITS) {
      const p = this.fileOf(split);
      if (!existsSync(p)) continue;
      const { org_type, interactive } = splitMeta(split);
      const raw = JSON.parse(readFileSync(p, "utf-8")) as RawCrmItem[];
      for (const item of raw) {
        const id = `${split}_${String(item.idx).padStart(4, "0")}`;
        const reward_metric: RewardMetric =
          item.reward_metric === "fuzzy_match" || item.reward_metric === "privacy_rejection"
            ? item.reward_metric
            : "exact_match";
        const skill: SkillGroup =
          TASK_SKILL[item.task] ?? (reward_metric === "privacy_rejection" ? "confidentiality" : "database");
        map.set(id, {
          id,
          idx: item.idx,
          split,
          org_type,
          interactive,
          task: item.task,
          skill,
          agent_type: EXTERNAL_FACING_TASKS.has(item.task) ? "external" : "internal",
          reward_metric,
          query: item.query,
          metadata: {
            required: item.metadata?.required ?? "",
            optional: item.metadata?.optional ?? "",
          },
          persona: item.persona ?? "",
          answer: Array.isArray(item.answer) ? item.answer : [null],
        });
      }
    }
    for (const [source, revision] of Object.entries(devRevisions)) {
      const base = map.get(`b2b_${source.padStart(4, "0")}`);
      if (!base || base.task !== revision.task) continue;
      const id = `b2b_${revision.idx}`;
      if (map.has(id) || this.revised.has(id)) throw Error(`Duplicate revised task ${id}`);
      const { required, ...fields } = revision;
      this.revised.set(id, { ...base, ...fields, id, revisedFrom: base.idx, metadata: { ...base.metadata, required } });
    }
    // Local extensions have their own namespace and never enter official splits.
    const extensions: CrmTask[] = JSON.parse(readFileSync(join(AGENT_ROOT, "scripts/extension60.json"), "utf8"));
    if (existsSync(this.fileOf("b2b"))) {
      for (const {idx, task, query, metadata, persona, answer, reward_metric} of extensions) {
        const id = "b2b_" + idx;
        if (idx < 20000 || idx >= 20060 || map.has(id) || this.revised.has(id)) throw Error("Bad extension id " + id);
        this.revised.set(id, {id, idx, task, query, metadata, persona, answer, reward_metric,
          split:"b2b", org_type:"b2b", interactive:false, skill:TASK_SKILL[task],
          agent_type: EXTERNAL_FACING_TASKS.has(task) ? "external" : "internal"});
      }
    }
    this.cache = map;
    return map;
  }

  get(id: string): CrmTask | undefined {
    return this.load().get(id) ?? this.revised.get(id);
  }

  // Full-split evaluation uses list() and never includes local revisions.
  catalog(split?: Split): CrmTask[] {
    const official = this.list(split);
    return split && split !== "b2b" ? official : official.concat([...this.revised.values()]);
  }

  list(split?: Split): CrmTask[] {
    const all = [...this.load().values()];
    return split ? all.filter((t) => t.split === split) : all;
  }

  count(split: Split): number {
    return this.list(split).length;
  }
}
