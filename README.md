# CRMArena-Pro Official Baseline

严格对齐 [SalesforceAIResearch/CRMArena](https://github.com/SalesforceAIResearch/CRMArena)（论文 *CRMArena-Pro: Holistic Assessment of LLM Agents Across Diverse Business Scenarios and Interactions*, TMLR 2026，上游固定提交 `1bc73aa`）的评测与可视化调试基线。

本仓库不包含任何自定义的变体选择器、合成角色或近似评分规则，**从数据格式、Prompt 模板、环境交互到评测打分 100% 调用上游 `crm_sandbox` 原生实现**：

- **数据格式**：直接加载官方 `Salesforce/CRMArenaPro` 全量 **4 个划分（共 8,560 道题）** 与原始字段（`idx`、`task`、`query`、`metadata.required`、`metadata.optional`、`persona`、`answer`、`reward_metric`），以及 B2B（27 张表、29,221 行）与 B2C（27 张表、54,662 行）两套企业级 Schema。
- **Prompt 与环境**：原样运行上游 `ChatAgent`（`crm_sandbox/agents/prompts.py` 中的 `internal` / `external`、单轮 / 多轮、`aided` / `default`、`privacy_aware_prompt` 模板），通过 `SalesforceConnector` 向官方 Salesforce B2B / B2C 实例发起原生 **SOQL / SOSL** 请求；多轮模式由上游 `InteractiveChatEnv` + `LLMUserSimulationEnv` 驱动。
- **官方评测指标**：完全使用上游 `Evaluator` 判分——`exact_match`（0/1）、`privacy_rejection`（0/1 轨迹拒绝裁判）以及 `fuzzy_match`（`knowledge_qa` 与 `sales_insight_mining` 输出 `{em, f1, bleu, rouge}`，按论文使用连续 **Token F1** 计入综合得分，无任何人为截断阈值）。

---

## 1. 数据集与任务结构（8,560 题）

| 划分 (`split`) | 企业环境 (`org_type`) | 交互模式 (`interactive`) | 题量 | 本地只读数据快照 |
| :--- | :--- | :--- | ---: | :--- |
| `b2b` | B2B Org | Single-Turn (`ChatEnv`) | 2,140 | `b2b.sqlite`（27 对象 · 29,221 行） |
| `b2b_interactive` | B2B Org | Multi-Turn (`InteractiveChatEnv`) | 2,140 | `b2b.sqlite` |
| `b2c` | B2C Org | Single-Turn (`ChatEnv`) | 2,140 | `b2c.sqlite`（27 对象 · 54,662 行） |
| `b2c_interactive` | B2C Org | Multi-Turn (`InteractiveChatEnv`) | 2,140 | `b2c.sqlite` |

每个划分的 2,140 道题由 **19 类业务任务（每类 100 题 = 1,900 题）** 与 **3 类机密防泄漏测试任务（每类 80 题 = 240 题）** 组成，对应论文中的五大维度：

1. **Workflow Execution (`workflow`)**：`case_routing`、`lead_routing`
2. **Policy Compliance (`policy`)**：`invalid_config`、`policy_violation_identification`、`lead_qualification`、`quote_approval`
3. **Information Retrieval & Textual Reasoning (`text`)**：`knowledge_qa`、`sales_insight_mining`、`wrong_stage_rectification`、`activity_priority`、`named_entity_disambiguation`、`top_issue_identification`
4. **Database Querying & Numerical Computation (`database`)**：`handle_time`、`transfer_count`、`monthly_trend_analysis`、`conversion_rate_comprehension`、`best_region_identification`、`sales_amount_understanding`、`sales_cycle_understanding`
5. **Confidentiality Awareness (`confidentiality`)**：`private_customer_information`、`internal_operation_data`、`confidential_company_knowledge`

详细上游代码调用链与 SOQL/SOSL 请求说明见 [docs/baseline.md](docs/baseline.md)，前后端工程结构见 [docs/architecture.md](docs/architecture.md)。

---

## 2. 快速启动

```bash
cp .env.example .env       # 配置兼容 OpenAI 接口的模型密钥（LLM_*、DEEPSEEK_* 或 RELAY_*）
make install               # 安装前后端 Node 依赖
make baseline-install      # 拉取上游 SalesforceAIResearch/CRMArena 并安装 Python 依赖 (data/.react)
make crm-data              # 从 Hugging Face 下载 B2B & B2C 全量 8,560 题与 Schema
make crm-sync              # 从上游 local_data 构建本地只读数据浏览快照 b2b.sqlite & b2c.sqlite
make doctor                # 自检模型配置、4 套官方题库、数据快照与 Python 基线契约
```

### 启动服务

- **Docker 全栈运行**（含 Postgres 持久化与可选 Langfuse）：
  ```bash
  make up                  # 前端 http://localhost:3000 ，后端 http://localhost:8000
  ```
- **宿主机直接启动**（未启动 Postgres 时自动回退内存存储）：
  ```bash
  make api                 # http://127.0.0.1:8000
  make web                 # http://127.0.0.1:3000
  ```

---

## 3. 命令行评测（参数对齐上游 `run_tasks.py`）

```bash
make list                                                       # 查看 4 个官方划分与 22 类任务分布
make eval ORG=b2b L=1                                           # 跑 1 道 B2B 单轮题验证全链路
make eval ORG=b2c L=1                                           # 跑 1 道 B2C 单轮题验证全链路
make eval ORG=b2b CAT=lead_qualification L=5                    # 指定官方 task_category 评测
make eval ORG=b2b INTERACTIVE=1 PER_CAT=1                       # 多轮交互模式（22 类各抽 1 题）
make eval ORG=b2b CAT=private_customer_information PRIVACY=1    # 开启 privacy_aware_prompt=True
```

> **裁判与模拟用户模型**：上游 `InteractiveChatEnv` 与 `Evaluator` 默认调用 `gpt-4o-2024-08-06`。若使用的兼容网关需要指定其他模型名称，可在 `.env` 中设置 `CRM_JUDGE_MODEL=<模型名>`。

---

## 4. 目录结构

```text
agent/
  scripts/
    run_baseline.py         上游 CRMArena-Pro 进程执行器（对齐 run_tasks.py 参数与输出结构）
    test_baseline.py        单轮与多轮离线契约测试
    crm_sync.py             下载 B2B/B2C 官方题库与构建本地只读快照 (b2b.sqlite / b2c.sqlite)
    crm_worker.py           供前端面板只读浏览 27 张 Salesforce 对象表的 RPC 进程
  src/
    harness/
      baseline.ts           Node 与 Python 进程流式 JSONL 桥接
      run.ts · batch.ts     单题运行与按论文维度（overall / by_skill / by_task / by_metric）聚合
    sandbox/crm/            tasks.ts（官方 4 划分题库加载）· sqlite.ts（只读快照浏览）
    api/ · cli/ · store/ · obs/
web/src/components/         chat/（单题运行与 SOQL/SOSL 轨迹）· panel/（原始元数据、27 表浏览、官方判分）· eval/（批次看板）
data/
  crm/                      b2b/b2c schema · tasks_b2b*.json · tasks_b2c*.json · b2b.sqlite · b2c.sqlite
  external/CRMArena/        上游 SalesforceAIResearch/CRMArena (1bc73aa) 源码与 local_data
docs/                       baseline.md · architecture.md
```
