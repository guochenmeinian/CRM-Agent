# 工程结构说明

本仓库作为上游 `SalesforceAIResearch/CRMArena` 的纯净运行与可视化外壳，只保留单一官方基线，不篡改任何上游 Prompt、环境交互与判分逻辑。

```mermaid
flowchart LR
  web["web · Next.js 15"] -- "HTTP / SSE" --> api["agent · Fastify API / CLI"]
  api -- "stdin JSON / stdout JSONL" --> py["agent/scripts/run_baseline.py"]
  py --> ca["上游 ChatAgent (prompts.py)"]
  py --> env["上游 ChatEnv / InteractiveChatEnv"]
  env -- "SOQL / SOSL" --> sf["Salesforce B2B / B2C Org"]
  env --> judge["上游 LLMUserSimulationEnv & Evaluator"]
  api -- "只读浏览" --> worker["crm_worker.py -> b2b.sqlite / b2c.sqlite"]
  api --> store[("Postgres / MemoryDb")]
```

1. **Python 官方执行适配（`agent/scripts/run_baseline.py`）**：直接加载 `data/external/CRMArena/crm_sandbox`，按上游 `run_tasks.py` 的完全相同参数（`org_type`、`interactive`、`eval_mode`、`privacy_aware_prompt`、`max_turns=20`、`max_user_turns=10`）运行单题，并将步骤与查询输出实时流式回传。
2. **评测聚合与 API（`agent/src/harness/` · `agent/src/api/` · `agent/src/cli/eval.ts`）**：支持全量 4 个划分（8,560 题）按官方 22 类 `task_category` 过滤与并发评测，按论文五大能力维度（`workflow`、`policy`、`text`、`database`、`confidentiality`）和三大指标统计得分。
3. **只读数据浏览器（`agent/scripts/crm_sync.py` · `crm_worker.py`）**：将上游 `local_data/crmarenapro_b2b_data.db`（29,221 行）和 `crmarenapro_b2c_data.db`（54,662 行）构建为本地只读 SQLite 快照，供前端右侧面板查阅真实表结构与记录，完全不介入评测执行。
