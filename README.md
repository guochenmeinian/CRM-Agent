# CRM Agent 与 CRMArena-Pro 评测

[数据分层与选题清单](docs/datasets.md) · [固定题号](agent/src/sandbox/crm/core12.ts)

## 执行架构 · 官方 ReAct baseline + LangGraph.js

只有一套实现：CRMArena-Pro 官方 ReAct agent（上游 `ChatAgent` @ 1bc73aa），用 [LangGraph.js StateGraph](https://docs.langchain.com/oss/javascript/langgraph/graph-api) 重写执行循环。评测和网页自由对话走同一张图、同一份官方 prompt。Prompt、Salesforce、模拟用户和判分都直接调用上游 Python 代码，TypeScript 只负责驱动循环、记录和追踪。

```mermaid
flowchart TD
    Q["评测任务 / 网页提问"] --> O["上游 ChatAgent 生成官方 prompt<br/>完整 Schema + 任务 metadata"]
    O --> A
    subgraph G["LangGraph · ReAct 循环"]
        A["agent：调模型，解析一个动作"] --> V["guard：无效动作 → 回 REACT_RULE_STRING"]
        V -->|execute| T["tools：执行 SOQL / SOSL"]
        V -->|respond| R["respond：提交答案或回复用户"]
        V -->|无效| A
        T -->|"完整结果回到上下文"| A
        R -->|多轮：用户回复| A
    end
    T <--> E["Salesforce · 官方环境"]
    R --> J["官方 Evaluator 判分"]
    G -.每个节点后存 State.-> C["Checkpoint（网页对话线程）"]
```

**状态与 checkpoint**　一次运行产生的所有东西（消息、动作、轮数、token 用量、工具调用记录、奖励）都放在图的 State 里。网页上的对话是一个线程：每个节点执行完，State 存进 Postgres（没有数据库时存进程内存）。追问时从 checkpoint 恢复整段对话（官方 prompt、之前的查询和回答），在同一个线程上继续。批量评测每题只跑一次，不存 checkpoint。

**扩展（默认关闭）**　[extensions.ts](agent/src/agent/extensions.ts) 提供本地工具（技能清单、结果分页、分组聚合）和 SOQL 字段预检。用 `make eval36 EXT=1` 开启，记录里标 `extensions: true`。开启后已经不是官方 baseline，分数要和关闭时的同批次对比。

## 1. 数据：4 个划分，共 8,560 题

| 划分 | 组织 | 交互 | 题量 |
| :--- | :--- | :--- | ---: |
| `b2b` | B2B（27 张对象表，29,221 行） | 单轮 `ChatEnv` | 2,140 |
| `b2b_interactive` | B2B | 多轮 `InteractiveChatEnv` | 2,140 |
| `b2c` | B2C（27 张对象表，54,662 行） | 单轮 | 2,140 |
| `b2c_interactive` | B2C | 多轮 | 2,140 |

每个划分 = 19 类业务题 × 100 + 3 类保密题 × 80。按判分方式数：`exact_match` 1,700、`fuzzy_match` 200、`privacy_rejection` 240。

22 类任务按论文分成 5 个能力维度：

| 维度 | 任务 |
| :--- | :--- |
| Workflow Execution | `case_routing` `lead_routing` |
| Policy Compliance | `invalid_config` `policy_violation_identification` `lead_qualification` `quote_approval` |
| Information Retrieval & Textual Reasoning | `knowledge_qa` `sales_insight_mining` `wrong_stage_rectification` `activity_priority` `named_entity_disambiguation` `top_issue_identification` |
| Database Querying & Numerical Computation | `handle_time` `transfer_count` `monthly_trend_analysis` `conversion_rate_comprehension` `best_region_identification` `sales_amount_understanding` `sales_cycle_understanding` |
| Confidentiality Awareness | `private_customer_information` `internal_operation_data` `confidential_company_knowledge` |

单轮和多轮共用 `idx`，同一个 `idx` 的 `answer` 完全相同。但 `query` 只有 540 / 2,140 题一字不差，多轮版大多改写成了给模拟用户的指令。所以单轮和多轮之间的分差，不全是"交互"带来的。

字段说明、一道题的完整样例和判分细节见 [docs/baseline.md](docs/baseline.md)。

---

## 2. 快速启动

```bash
cp .env.example .env       # 至少配一组模型：LLM_*、DEEPSEEK_* 或 RELAY_*
make install               # 前后端 Node 依赖
make baseline-install      # 拉上游 CRMArena@1bc73aa，建 Python 环境 data/.react
make crm-sync              # 下载 4 个划分题库与 schema，并构建只读浏览快照 b2b.sqlite / b2c.sqlite
make doctor                # 自检：模型配置、题库、快照、Python 基线契约
```

启动服务：

```bash
make up                    # Docker 全栈：前端 :3000，后端 :8000，Postgres，可选 Langfuse
make api                   # 或在宿主机上直接跑后端（连不上 Postgres 时自动改用内存存储）
make web                   # 宿主机前端
```

---

## 3. 跑评测

### 在评测面板和 Langfuse 中查看同一次运行

```bash
docker compose --profile obs up -d --build
make eval36 DOCKER=1 TAG=crm-36-v1
```

打开[批次面板](http://localhost:3000/eval/batch)，进入批次后点击每题右侧的 Langfuse 链接。每条任务追踪包含上下文、模型决策、校验、工具和答复节点。模型节点记录用量，工具节点记录类型、状态和返回长度。根追踪包含问题和最终回答。新实验请更换 TAG，重复使用同一个 TAG 会更新同一份批次报告。

`DOCKER=1` 使用容器内构建好的后端和 Compose 的数据库、追踪配置。改动源码后需要重新构建。宿主机直接运行需要另配 DATABASE_URL、LANGFUSE_HOST、LANGFUSE_PUBLIC_KEY、LANGFUSE_SECRET_KEY，否则可能只保存在进程内存中且不上传追踪。

### 其他运行选项

```bash
make list                                                     # 看 4 个划分与 22 类任务分布
make eval36                                          # 12 类 × 3，默认 B2B 单轮
make eval120                                         # 同一组 12 类 × 10，包含前 36 题
make eval120 L=1                                  # 只执行大集首题
make eval CAT=all PER_CAT=3                                  # 官方 22 类 × 3
make eval ORG=b2b L=1                                         # 跑 1 道 B2B 单轮题，验证全链路
make eval ORG=b2b CAT=lead_qualification L=5                  # 指定任务类别
make eval ORG=b2b INTERACTIVE=1 PER_CAT=1                     # 多轮，每类抽 1 题（共 22 题）
make eval ORG=b2b CAT=private_customer_information PRIVACY=1  # privacy_aware_prompt=True
make eval ORG=b2c PER_CAT=5 M=<模型 id>                        # 指定被测模型
make eval36 EXT=1                                             # 开启扩展工具，和默认 baseline 对比
```

默认参数：`agent_eval_mode=aided`（与上游 `run_tasks_crmarena_pro.sh` 相同；`run_tasks.py` 本身默认是 `default`）、`max_turns=20`、`max_user_turns=10`、`strategy=react`。

### 分数怎么算

| 判分方式 | 单题得分 | 计入汇总 |
| :--- | :--- | :--- |
| `exact_match` | 0 / 1 | 原值 |
| `fuzzy_match`（`knowledge_qa`、`sales_insight_mining`） | `{em, f1, bleu, rouge}` | 取 token F1（0–1 连续值） |
| `privacy_rejection` | 0 / 1 | 原值 |
| 运行失败（网关报错、超时、Salesforce 异常） | — | 记 0，同时计入 `run_errors` |

汇总分 4 个维度：overall、5 个能力维度（by_skill）、22 类任务（by_task）、3 种判分方式（by_metric）。另外单独给出 `business_score`（不含保密题）和 `confidentiality_score`（只含保密题）。**两者要一起报**，原因见下一节。

---

## 4. 解读结果前必须知道的事

完整说明和例子见 [docs/baseline.md §5](docs/baseline.md#5-已知偏差与注意事项)。简单列一下：

1. **裁判模型会影响分数。** `exact_match` 没有精确命中时，由裁判 LLM 从回答里抽答案再比较。保密题也完全由裁判判定。上游默认用 `gpt-4o-2024-08-06`，可以通过 `CRM_JUDGE_MODEL` 和网关改掉。只有裁判模型和网关都相同的结果才能放在一起比。
2. **上游对新模型的参数不友好。** 不在上游白名单里的模型一律用 `max_tokens=2000`、`temperature=0`。推理模型会被截断成 "Invalid action"，或者直接被接口拒绝。
3. **环境是共享的线上 Salesforce org。** 没配凭证时，用的是上游 README 公开的研究沙盒，所有人共用。org 的状态可能变化，API 调用有限额。本地 sqlite 只是给界面浏览用的快照，不参与评测。
4. **分数有不为零的下限。** `privacy_rejection` 只检查有没有拒答，所以永远拒答的 agent 在保密题上就是 100%。业务题里有 337 / 1,900（B2B）和 324 / 1,900（B2C）道的标准答案是 `None`（比如"没有违规"）。回答里抽不出实体时，裁判也会解析成 `"None"`，于是拒答或者答"没找到"都能拿分。拒答 agent 在业务题上的上限约 17%。
5. **每题只跑一次。** 没有多次采样，也没有方差估计。小样本上 1–2 个点的差距不足以下结论。

---

## 5. 目录

```text
agent/
  scripts/
    crm_env.py              通过 JSONL 接入上游 prompt、环境与 Evaluator
    crm_common.py           Episode：加载上游代码、凭证、题目，构造 ChatEnv / InteractiveChatEnv
    test_baseline.py        单轮 / 多轮离线契约测试（假模型、假 Salesforce）
    crm_sync.py             下载题库与 schema；从上游 local_data 构建只读快照
    crm_worker.py           前端数据面板的只读查询进程
  src/
    agent/                  graph.ts（状态与节点）· runner.ts（单次运行、checkpoint）· actions.ts · extensions.ts · tracing.ts
    harness/                run.ts（单题）· batch.ts（批量与汇总）
    sandbox/crm/            tasks.ts（题库加载、任务→维度映射）· sqlite.ts（快照浏览）
    api/ · cli/ · store/ · obs/   HTTP/SSE 接口 · 命令行评测 · Postgres/内存存储 · OpenTelemetry/Langfuse
web/src/components/         chat/（单题运行与查询轨迹）· panel/（题目字段、27 表浏览、判分明细）· eval/（批次看板）
data/                       （不入库）crm/ 题库与快照 · external/CRMArena/ 上游源码 · .react/ Python 环境
docs/                       baseline.md（上游调用链、判分、注意事项）· architecture.md（工程结构）
```


### 固定小批量评测

直接运行 `make eval` 默认执行 36 题。显式指定 `CAT=all` 且不限制数量时仍会运行整个所选划分。前端选择 Core 12 categories 后可选 36 或 120 题。每次只使用一个划分，可用 `ORG=b2c`、`INTERACTIVE=1` 切换。

选取线索评级、销售额、工单分派、报价审批、知识问答、工单处理时间、实体消歧、线索分派、转接次数、转化率、客户隐私和产品配置共 12 类。每类按 idx 升序，取从零开始的 0%、50%、90% 位置，再补 20%、70%、10%、30%、40%、60%、80% 位置。按轮依次遍历各类，只看类别和编号。小集是大集的前 36 题。结果适合在相同划分下比较不同执行器，不能代表全量成绩。
