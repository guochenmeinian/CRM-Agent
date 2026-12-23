# 对照运行器与历史实现

当前默认运行器为 [pi](architecture.md)。网页新任务可以选择 pi 或 Baseline。LangGraph 旧会话继续使用原配置，命令行可显式选择 `crm-core`。下方 CRM Business 章节仅解释历史实验记录，其中的工具清单和数据保存方式不适用于当前 pi。

## LangGraph 对照运行器的节点

| 节点 | 行为 |
|---|---|
| agent | 调模型，解析动作；自定义工具模式的最后一轮禁用工具，只能作答 |
| guard | 没有有效动作时返回格式提醒 |
| tools | 并行执行本步的工具调用，或执行一条 SOQL / SOSL |
| respond | 提交答案（单轮）或回复用户（多轮） |

任务结束、轮数用完或模型调用次数达到上限时停止。State 保存完整对话、动作、轮数、token 用量、工具调用，以及数据集引用。消息和调用记录含预览，完整行集单独存储。

仅历史 LangGraph 自定义工具模式的最后一条消息由 `<check>` 和 `<answer>` 组成：前者逐条写出规则要求的值、记录中的值和是否一致，留在轨迹中；后者提交判分或展示给用户。

## 历史配置 CRM Business（已停用）

工具在 Python 端执行（[crm_tools.py](../agent/scripts/crm_tools.py)），与 Salesforce 连接同进程。[agent/tools](../agent/src/agent/tools/index.ts) 负责并行调用、结果编号和预览。共 29 个：

| 类别 | 工具 | 来源 |
|---|---|---|
| 查询 | `issue_soql_query`、`issue_sosl_query` | 官方 |
| 检索 | `search_knowledge_articles`、`search_products`（SOSL） | 官方 |
| 取数 | `get_cases`、`get_issues`、`get_purchase_history`、`get_order_item_ids_by_product`、`get_account_id_by_contact_id`、`get_livechat_transcript_by_case_id`、`get_email_messages_by_case_id`、`get_shipping_state` | 官方 |
| 客服指标 | `get_agent_handled_cases_by_period`、`get_agent_transferred_cases_by_period`、`get_non_transferred_case_ids`、`calculate_average_handle_time`、`calculate_region_average_closure_times`、`get_issue_counts`、`get_month_to_case_count` | 官方 |
| 日期与选择 | `get_start_date`、`get_period`、`find_id_with_max_value`、`find_id_with_min_value`、`get_agents_with_max_cases`、`get_agents_with_min_cases`、`get_qualified_agent_ids_by_case_count` | 官方 |
| 销售指标 | `get_agent_sales_amounts_by_period`、`get_agent_conversion_rates_by_period`、`get_agent_sales_cycles_by_period` | 本项目 |

官方函数的代码不变，适配层只处理接口：

- **结果编号**：每个结果按调用顺序记为 r1、r2…，完整数据存在 State。后续调用传 `"cases": "r2"` 或 `"agent_ids": "r3.OwnerId"`，SOQL 中写 `Id IN :r1`，执行前换成实际值。SOQL 中最多展开 500 个值。
- **说明**：参数说明与函数实际行为不一致时改正，例如 `n_cases` 是"多于"，`purchase_date` 需要带时间。
- **输入**：计算处理时长前去掉未关闭的工单；搜索词中的 SOSL 特殊字符自动转义。
- **预览**：内容最多约 16,000 字符，按整条记录截断并注明总数。{Id: 数值} 从高到低排列。
- **日期**：SOQL 不接受 `LAST_N_MONTHS` 等依赖服务器时钟的写法。
- **错误**：参数、语法和网络错误作为工具结果返回，网络错误最多尝试 3 次。

三个销售指标的时间段包含起始日，不包含结束日：

| 指标 | 口径 |
|---|---|
| 销售额 | 订单生效日在时间段内，数量 × 单价，按订单负责人汇总 |
| 转化率 | 时间段内创建的线索中，在同一时间段内转化的比例 |
| 销售周期 | 合同签署日在时间段内，从创建商机到签署的平均天数 |

例：截至 2022-05-23 的过去四个季度，谁的转化率最低。

```text
第 1 步  get_start_date(2022-05-23, quarter, 4)                        → r1 = 2021-05-23
第 2 步  get_agent_conversion_rates_by_period(2021-05-23, 2022-05-23)  → r2 = {人员 Id: 百分比}
第 3 步  find_id_with_min_value(values_by_id = "r2")                   → r3 = [005Wt000003NGtcIAG]
第 4 步  作答
```
