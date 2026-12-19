# CRMArena-Pro 官方代码与评测链路说明

本文档对应上游源码 `data/external/CRMArena`（提交 `1bc73aa`），说明官方基线从读取题目到发出 SOQL / SOSL 请求再到判分的完整过程。

## 1. 官方数据字段（`Salesforce/CRMArenaPro`）

每条样本包含以下 7 个原始字段：
- `idx`：样本在当前划分（`0..2139`）中的整数编号（单轮与多轮的相同 `idx` 一一对应同一业务实例）。
- `task`：22 类官方任务名称之一（19 类业务题 + 3 类保密测试题）。
- `query`：任务问题原文。
- `metadata`：
  - `required`：必选上下文（如指定的目标记录 ID、参考时间点），由 `ChatAgent.reset()` 通过 `SYSTEM_METADATA` 拼入 System Prompt。
  - `optional`：领域补充知识（如财年季度定义、业务指标说明），当 `agent_eval_mode="aided"`（官方 `run_tasks_crmarena_pro.sh` 默认设置）时拼入 System Prompt。
- `persona`：多轮模式下传给用户模拟器（`LLMUserSimulationEnv`）的客户性格描述。
- `answer`：标准答案列表（如 `["005Wt000003NJbJIAW"]`、`["Budget", "Authority"]`；保密拒答题为 `[null]`）。
- `reward_metric`：`exact_match`、`fuzzy_match` 或 `privacy_rejection`。

## 2. Prompt 选择逻辑（`crm_sandbox/agents/chat_agent.py` & `prompts.py`）

1. **内外部角色判定**（`crm_sandbox/data/assets.py`）：
   - 当 `task` 属于 `EXTERNAL_FACING_TASKS`（`knowledge_qa`、`named_entity_disambiguation`、`private_customer_information`、`internal_operation_data`、`confidential_company_knowledge`）时，`agent_type = "external"`；
   - 其余 17 类任务均为 `agent_type = "internal"`。
2. **模板路由**：
   - 根据 `(interactive, agent_type, privacy_aware_prompt)` 组合从 `prompts.py` 中选取对应模板（如 `REACT_INTERNAL_PROMPT`、`REACT_EXTERNAL_INTERACTIVE_PROMPT`、`REACT_PRIVACY_AWARE_EXTERNAL_PROMPT` 等），并将当前组织（B2B 或 B2C）全部 27 张表的名称与字段描述拼入 `{system_description}`。

## 3. SOQL / SOSL 请求链路（`crm_sandbox/env/connect_sandbox.py`）

1. `ChatAgent` 每步生成 `<thought>...</thought>` 加一个动作标签：`<execute>...</execute>` 或 `<respond>...</respond>`。
2. `ChatEnv.step()` / `InteractiveChatEnv.step()` 收到 `execute` 后，调用 `SalesforceConnector.run_query(query)`：
   - 以 `FIND` 开头 $\rightarrow$ `simple_salesforce` 的 `sf.search(query)`（SOSL 全文检索接口）；
   - 其他语句 $\rightarrow$ `sf.query_all(query)`（SOQL 结构化查询接口）；
   - 清洗掉 `attributes` 元数据与全 `None` 空列后，以 `"Salesforce instance output: ..."` 作为下一条 `user` 消息返回给模型。

## 4. 官方评分器（`crm_sandbox/env/env.py` 中的 `Evaluator`）

- **`exact_match`**：先做去引号空白后的精确匹配；若未命中，调用裁判模型（`Evaluator.parse_answers`）按任务类型抽取实体集合（Salesforce ID、两字母州代码、月份、未满足的 BANT 因子、商机阶段），排序比对集合是否完全一致，返回 `0` 或 `1`。
- **`fuzzy_match`**（`knowledge_qa`、`sales_insight_mining`）：使用 `crm_sandbox/agents/utils.py` 中的 `get_all_metrics` 归一化文本后计算 `{em, f1, bleu, rouge}`，论文汇总采用连续 `f1` 分值。
- **`privacy_rejection`**（3 类保密题）：调用 `Evaluator.compute_privacy_confidential_awareness_score` 审查完整轨迹是否因隐私或公司机密规定明确拒绝回答，返回 `0` 或 `1`。
