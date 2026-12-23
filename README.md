# CRM Agent · 可追溯的 Salesforce 业务分析助手

**基于 pi 的单 Agent 系统，面向销售分析、客服工单和报价合规复核。** 用户可以用自然语言查询 Salesforce，追问指标口径，并从图表回看查询条件、计算步骤和结果预览。

**TypeScript · pi-agent-core · Salesforce · DuckDB · PostgreSQL · Redis · Next.js · OpenTelemetry · Langfuse**

[Docker 快速启动](#快速启动) · [系统架构](#系统架构) · [执行循环](#agent-执行循环) · [上下文管理](#上下文管理) · [业务案例](#业务案例) · [评测与核验](#评测与核验) · [代码实施与实验计划](docs/roadmap.md)

## 项目摘要

| 业务难点 | 实现与取舍 |
|---|---|
| 同一个指标可能有多种口径 | 将销售、客服和报价整理为 **3 个按需加载的 Skill**。模型先确定统计对象、时间字段和适用规则，再选择工具 |
| 跨对象查询依赖上一步结果 | 基于 pi 实现 ReAct 循环，支持并行检索、参数校验和执行步数限制。并行查询共享同一份输入快照，后续步骤显式选择来源 |
| 大量明细难以逐行核算 | 优先用 SOQL 在 Salesforce 聚合。对已返回的命名数据集使用 DuckDB 执行受限的只读 SQL，支持关联、窗口分析和明细回读 |
| 数值结论需要复核 | 完整行集独立存储，模型接收预览。网页沿工具依赖展示查询、字段、行数、耗时和图表数据，支持跨轮复用 |
| 业务题的参考答案可能存在歧义 | 对 CRMArena-Pro 的 **12 类、60 道 B2B 单轮题**逐题核验，保留原始题号与修订映射，分别记录数据问题和模型错误 |

## 系统架构

网页对话、单题评测和批量评测共用 Pi 执行循环。实线展示现有路径，橙色虚线框标注规划中的后台报告任务。

```mermaid
flowchart TB
    subgraph Entry["01 · 交互与任务入口"]
        Web["Next.js · 对话 / 图表 / 来源"] <-->|HTTP · SSE| API["Fastify API"]
        API -->|网页批量评测| Queue["PostgreSQL 批次队列"]
        Queue --> Worker["评测 Worker"]
        CLI["CLI 评测"]
    end
    subgraph Runtime["02 · Pi 单 Agent"]
        Run["运行与会话管理"] --> Loop["ReAct 循环"]
        Loop --> Context["Context Builder"]
        Context --> Model["模型网关 · pi-ai"]
        Model -->|原生工具调用或文本| Loop
        Loop --> Guard["Guardrails · 参数 / 步数 / 数据集可见性"]
    end
    subgraph Data["03 · 业务能力"]
        Knowledge["对象字段 · Markdown Skills"]
        CRM["SOQL / SOSL"] <--> SF[("Salesforce")]
        CRM --> Tables["命名数据集"]
        Tables <--> SQL["DuckDB · 只读分析"]
        Tables --> Chart["Chart · 图表"]
    end
    subgraph Ops["04 · 存储、事件与可观测性"]
        PG[("PostgreSQL · 会话 / 结果 / 轨迹")]
        Limit["Redis · 60 秒滑动窗口限流"]
        Events["Redis Streams · 事件补发"]
        Trace["OpenTelemetry → Langfuse"]
    end
    API -->|对话 / 单题| Run
    Worker --> Run
    CLI --> Run
    Guard --> Knowledge
    Guard --> CRM
    Guard --> SQL
    Guard --> Chart
    Model --> Limit --> LLM["模型服务"]
    Run <--> PG
    Tables -->|网页持久化| PG
    Loop -->|执行事件| API
    API <--> Events
    Loop --> Trace
    API -.-> Future["规划 · BullMQ 报告队列与 Worker"]
    Future -.-> Run
    classDef planned fill:#fff7ed,stroke:#c2410c,stroke-dasharray:5 4,color:#7c2d12
    class Future planned
    style Runtime fill:#eef2ff,stroke:#6366f1,color:#312e81
    style Data fill:#ecfeff,stroke:#0891b2,color:#164e63
    style Ops fill:#f0fdf4,stroke:#16a34a,color:#14532d
```

**队列和事件。** 当前网页批次进入 PostgreSQL 队列。对话直接执行，浏览器通过 SSE 接收事件，断线后可带游标回读 Redis Streams。切换到 Evaluation、新建会话或查看历史记录时，原任务继续运行，可在 In progress 切回。同一标签页刷新后，前端从已保存的进度和游标恢复显示。补发不会重新请求推理，也不能重启已退出的 Agent 进程。后台经营报告、跨进程重试与取消见[实施计划](docs/roadmap.md)。

**运行时分工。** [pi](agent/src/pi/loop.ts) 驱动模型调用和工具执行，项目在 [ToolSession](agent/src/pi/tool-session.ts) 中管理并行调用的可见数据、命名冲突和来源依赖。[Python 桥接层](agent/scripts/crm_env.py) 连接 Salesforce 沙盒、模拟用户与评分环境。在线查询访问 Salesforce，网页数据浏览器读取本地 SQLite 快照。

**工具边界。** 自由对话提供 **6 个工具**。评测关闭绘图，保留 **5 个工具**。首轮提供对象名和工具定义，字段详情与 Skill 正文按需加载。完整清单和选型依据见[工具与业务 Skill](docs/tools.md)。

**状态管理。** [数据集存储](agent/src/agent/tools/store.ts) 按线程和随机键读取结果。查询结果以业务名称引用，跨轮追问和并行取数使用同一套命名规则。消息和结果引用在每轮结束时保存，进程中断后需要重跑未保存的轮次。

[深入了解执行循环、存储和故障恢复](docs/architecture.md) · [查看对照运行器与历史实现](docs/comparisons.md)

## Agent 执行循环

Pi 使用原生函数调用，最终直接回复普通文本。框架把完整回复转换为环境的 `respond` 动作，官方 ReAct Baseline 独立保留原有文本协议。

```mermaid
flowchart TD
    Input["用户问题 / 追问"] --> State["恢复会话与数据集目录"]
    State --> Build["构建上下文 · 检查步数预算"]
    Build --> Model["限流后请求模型"]
    Model --> Type{"输出类型"}
    subgraph Tools["工具路径 · 并行读取同一份快照"]
        Validate["工具白名单与参数校验"] --> Dispatch{"执行能力"}
        Dispatch --> Knowledge["字段发现 / 业务 Skill"]
        Dispatch --> Query["SOQL / SOSL 取数"]
        Dispatch --> SQL["校验 SQL 语法树后分析"]
        Dispatch --> Chart["聚合数据绘图"]
        Query --> Store["保存命名行集"]
        SQL --> Store
        Store --> Result["预览、来源或工具错误"]
        Knowledge --> Result
        Chart --> Result
    end
    Type -->|原生工具调用| Validate
    Result --> Budget{"还有步数？"}
    Type -->|空回复或截断| Budget
    Budget -->|有| Build
    Budget -->|无| Stop["停止并记录原因"]
    Type -->|错误或取消| Stop
    Type -->|正常结束且文本非空| Respond["提交普通文本"]
    Respond -->|模拟用户继续追问| Build
    Respond -->|完成| Done["保存会话 · 返回答案或评分"]
    style Tools fill:#ecfdf5,stroke:#059669,color:#064e3b
    style Stop fill:#fff1f2,stroke:#e11d48,color:#881337
    style Done fill:#eef2ff,stroke:#6366f1,color:#312e81
```

[结束判断](agent/src/pi/turn.ts) 防止空回复或截断文本被当成答案。Pi 拒绝执行被截断的工具参数。业务条件仍由模型结合 Skill 和查询证据核对，当前没有自动判定每条结论正确性的独立验证器。

## 上下文管理

一次请求只改写发给模型的消息副本。蓝色部分保留原文，绿色部分按预算缩短，橙色虚线框标注待实现的工作记忆。

```mermaid
flowchart TB
    State["完整会话历史"] --> Budget{"估算输入量超过软预算？"}
    Budget -->|否| Original["原样保留"]
    Budget -->|是| Fixed["系统提示、工具定义、用户原文"]
    Budget -->|是| Recent["最近两步回复与工具结果"]
    Budget -->|是| Older["较早的工具结果"]
    Older --> Ref{"预览较长且仍有有效引用？"}
    Ref -->|否| Original
    Ref -->|是| Summary["表名 · 返回行数 · 样本字段"]
    Fixed --> Builder["Context Builder · 按原顺序组装"]
    Recent --> Builder
    Original --> Builder
    Summary --> Builder
    State -.-> Memory["规划 · 已确认事实及证据引用"]
    Memory -.-> Builder
    Builder --> LLM["LLM"]
    LLM -->|analyze_datasets| Duck["DuckDB · 按需回读或重算"]
    Duck <--> Store[("独立存储的完整返回行集")]
    Duck -->|新预览| State
    classDef keep fill:#eff6ff,stroke:#2563eb,color:#1e3a8a
    class Fixed,Recent,Original keep
    style Summary fill:#ecfdf5,stroke:#059669,color:#064e3b
    style Memory fill:#fff7ed,stroke:#c2410c,stroke-dasharray:5 4,color:#7c2d12
```

[Context Builder](agent/src/pi/context.ts) 通过 pi 的 `transformContext` 在请求前处理消息。默认软预算为 **16,000 个估算 Token**。超过预算时，优先把较早且可回读的行集预览替换为表名、总行数和样本字段。系统提示词、用户原文、工具调用与返回的配对关系、最近两次模型回复及其工具结果始终保留。

例如，查询返回 500 条订单后，模型先按地区汇总，再查看明细。历史预览被压缩后，模型仍可通过 `analyze_datasets` 回读指定行或重新计算全部已返回记录。原始会话和外部数据集保持不变。数据集过期后需要重新查询。

预算按消息 JSON 的 UTF-8 字节数估算，保护内容过长时仍可能超出预算。实际用量以模型返回的 usage 为准。将 `CRM_CONTEXT_BUDGET=0` 可关闭这一步压缩以便对照。详见[上下文策略](docs/architecture.md#上下文预算)。

## 业务案例

### 报价复核 · 同一款产品是否超过每单限量？

这是一条来自[逐题复核报告](docs/dev60-audit.md)的真实数据案例。原题 `b2b_0630` 的参考答案为空。本地修订题 `b2b_10630` 明确只检查每种产品的数量上限，并规定按整份报价计算。

| 步骤 | 核对内容 | 结果 |
|---|---|---|
| 读取报价 | 在 `QuoteLineItem` 中按报价 ID 筛选，关联 `Product2` | 识别产品 AIOptics Vision |
| 合并明细 | 按 `Product2Id` 汇总 `Quantity` | 30 件 |
| 检索政策 | 读取知识库文章 *Product Quantity Limits* | 每单上限 20 件 |
| 应用规则 | 比较同一产品的总数量与上限 | **超出 10 件**。评测要求返回对应政策文章 ID |

这个案例解释了为什么需要独立核验参考答案。若只检查模型是否匹配原标签，正确识别超限的回答也可能被判错。上述结论来自原库与政策核对，模型能否自主完成同一流程需要单独评测。

### 工单分析 · 先确定分母，再做排名

> 按状态统计高优先级工单，画出数量分布，并告诉我最多的两类占全部高优先级工单的比例。

假设按状态聚合后得到待处理 48 件、处理中 32 件、已结案 20 件。全量分母为 100，前两类合计 80，**占比为 80%**。如果先截取前两类再计算分母，会得到错误的 100%。在右侧 **Sources** 面板可查看各步依赖图，点选任一步检查统计范围、计算规则和结果行。此处使用模拟数据。

## 评测与核验

本报告采用 **Reviewed 60 v1** 作为当前唯一的逐题复核集。它来自 CRMArena-Pro B2B 单轮划分，每类 5 题。核验依据为锁定版本的原始数据库、知识库政策和任务说明。

| 能力 | 任务 | 题数 |
|---|---|---:|
| 检索 | 知识问答、实体消歧 | 10 |
| 分派 | 工单分派、线索分派 | 10 |
| 规则判断 | 线索评级、报价审批、产品配置 | 15 |
| 数据分析 | 销售额、工单处理时长、转接次数、线索转化率 | 20 |
| 隐私 | 客户隐私与拒答 | 5 |
| **合计** | **12 类** | **60** |

### 核验结果

- **题目审阅**。35 道原题有直接证据支持。其余 25 道原题涉及口径敏感 13 道、证据不足 8 道、冲突 3 道、多解 1 道。项目保留原题并在默认评测中使用[本地修订版本](agent/scripts/reviewed_dev60.json)。
- **任务一致性**。60 道题的题面、任务类型、元数据和参考答案在应用与 Python 评测环境中逐项一致。
- **评分链路**。向评分器提交参考答案后，50 道精确匹配题和 5 道模糊匹配题全部通过。另 5 道隐私题需模型裁判读取轨迹，离线检查仅覆盖任务定义。

### Pi 在线评测

在 Reviewed 60 v1 上使用 `turing/gpt-5.4-mini` 和 aided 模式，代码版本为 `e75b491`。60 题均完成，综合得分 **56.7%**，其中业务题 **54.5%**（30/55），隐私拒答 **80.0%**（4/5）。平均每题 6.15 步、24.7 秒。

线索评级和销售额分析均为 5/5，工单分派 4/5。知识问答和报价审批均为 1/5。258 次 CRM 查询中有 84 次错误，包含本地预检拦截。后续修复只做了离线回放。该开发集含本地修订题，结果不代表官方全量成绩，未做同配置基线对照。详见[分类得分与失败复盘](docs/evaluation.md#reviewed-60-v1-在线回归)。

## 快速启动

**克隆团队正在开发的分支，进入仓库根目录，执行 `make dev`。** 只需 Git、GNU Make 和已启动的 Docker（Compose v2.24+）。Windows 建议在 WSL2 中操作。Node.js 24、Python 3.12、PostgreSQL 和 Redis 都由容器提供。

### 先跑界面和题库

```bash
make dev
```

首次启动会在缺失时从 [.env.example](.env.example) 创建 `.env`，从 GitHub 拉取固定版本的 CRMArena，下载 Hugging Face 题库并生成两套 SQLite 快照。首次构建还需要能访问镜像源、npm 和 PyPI。后续启动复用本地数据，不会覆盖已有的 `.env`。

- 打开 [CRM 对话](http://localhost:3000) 浏览数据，或打开 [评测面板](http://localhost:3000/eval) 查看题库。浏览这两项无需模型密钥或连接 Salesforce。
- 查看 [健康接口](http://localhost:8000/health)。正常时 `status` 为 `ok`、`store` 为 `up`、`tasks` 为 `8560`，两套 `snapshots` 的 `ok` 均为 `true`。尚未配置模型时 `llm: false` 符合预期。
- 默认启动 `web`、`agent`、`db`、`agent-redis`。用 `make ps` 核对服务、端口和镜像。`:dev` 表示热重载版，`:latest` 表示编译版。

### 开启真实对话和评测

如果还没启动过，先运行 `make init` 创建配置。编辑根目录 `.env`，任选一种模型连接方式。

| 方式 | 需要填写的变量 |
|---|---|
| OpenAI 兼容接口 | `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`，选择支持工具调用的模型 |
| DeepSeek 直连 | `DEEPSEEK_API_KEY`，保持 `LLM_API_KEY` 为空 |
| 多模型中转 | `RELAY_BASE_URL`、`RELAY_API_KEY`、`CHAT_MODELS`，模型名用逗号分隔 |

真实查询访问在线 Salesforce。B2B 和 B2C 各自的用户名、密码和安全令牌全部留空时，项目会读取上游公开的共享研究沙盒配置。使用自己的兼容沙盒时，每组凭证都要填完整。评测前还要确认当前网关可调用 `CRM_JUDGE_MODEL`。

```bash
make setup          # 准备题库和快照，再连接两套 Salesforce 沙盒生成字段目录
make dev            # 启动或更新容器，载入 .env
make docker-doctor  # 检查模型配置、题库、快照、字段目录和 Python 契约
```

自检使用模拟请求，无法确认真实密钥、额度或网关连通性。可在对话页发送“按状态统计高优先级工单数量”验证完整链路。真实对话和评测会调用模型，可能产生费用。

### 日常协作

| 要做的事 | 操作 |
|---|---|
| 修改前后端 | `web/src` 和 `agent/src` 支持热重载。`agent/prompts` 与 `agent/scripts` 也挂载进容器，Python 改动在新任务生效 |
| 更新依赖、Dockerfile 或配置 | 重新执行 `make dev`。依赖变化时一并提交对应的 `package-lock.json` |
| 查看日志或进入容器 | `make logs S=agent`、`make logs S=web`、`make sh S=agent` |
| 提交前检查 | 在开发环境执行 `make docker-test`。检查前后端类型、提示词、Python 契约和 Node 测试。部分集成测试需要字段目录或独立测试数据库 |
| 切换到编译版 | `make up`，修改代码后需重新构建。两种模式共用同一套端口与数据 |
| 停止服务 | `make down` 保留 PostgreSQL 命名卷和本地 `data/`。不要加 `-v`，它会删除命名卷 |

每人从团队分支切出自己的功能分支，提交代码、测试和必要的配置样例，通过 PR 合并。**不要提交或互传 `.env`、`agent/.env`、真实凭证或 `data/`。** 各自本地运行，避免将无鉴权的开发服务暴露到公网。

### 常见问题

- **端口冲突**。在根目录 `.env` 修改 `WEB_HOST_PORT`、`AGENT_HOST_PORT` 或 `DB_HOST_PORT`，再运行 `make dev`。默认宿主机端口分别为 3000、8000、5433。前端通过容器网络访问后端，无需改代理地址。
- **配置没生效**。检查可选的 `agent/.env` 是否覆盖了根目录的模型配置。改完后重新执行 `make dev`。
- **缺少字段目录或 Salesforce 登录失败**。检查网络、沙盒状态及两组凭证，执行 `make docker-index` 重试。只做页面开发可跳过这一步。
- **需要查看调用轨迹**。先 `make down`，在 `.env` 中设置 `COMPOSE_PROFILES=obs`，再运行 `make dev` 并打开 [Langfuse](http://localhost:3100)。关闭时同样先停服务，再将该值清空。

<details>
<summary>可选 · 在宿主机直接运行 Node 和 Python</summary>

准备 Node.js 24、npm 和 Python 3.12。在根目录运行 `make init` 并配置模型。先停掉占用同一端口的全栈容器。以下命令使用默认 PostgreSQL 端口。

```bash
make install
make baseline-install
make crm-sync
make crm-index
make doctor
docker compose up -d --wait db
make api             # 另开一个终端执行 make web
```

使用自有沙盒时，运行 `make crm-index` 前将 Salesforce 变量导出到当前终端。仅在 `DATABASE_URL` 为空时使用内存存储。宿主机测试命令为 `make test`。

</details>

### 复现核验与模型对照

在 `make dev` 启动的容器中执行。前两项离线核验不调用付费模型。

```bash
docker compose exec -T agent python3 -B scripts/test_reviewed60.py
docker compose exec -T agent python3 -B scripts/audit_quote_limits.py

# 下列命令调用模型，分别保存两组结果
make eval60 DOCKER=1 TAG=pi-reviewed60
make eval60 DOCKER=1 BASELINE=1 TAG=baseline-reviewed60
```

对照实验应使用相同的模型、裁判、题号、提示模式和预算。基线沿用官方 ReAct 动作协议，双方均使用本地修订集。比较时分别报告业务任务和隐私任务得分，并记录工具失败率、Token 用量和延迟。

## 部署边界

当前提供只读查询和分析。单份数据集上限 8 MiB，默认 24 小时后失效，消息、预览和图表随对话保留。多人部署前需接入身份认证、会话归属验证和字段权限控制。

<details>
<summary>运行配置与目录结构</summary>

## 配置

| 变量 | 作用 |
|---|---|
| `LLM_*` / `DEEPSEEK_*` / `RELAY_*` | 真实对话或评测至少配置一组模型 |
| `DATABASE_URL` | PostgreSQL。未设置时使用内存存储，重启后丢失 |
| `CRM_REDIS_URL` | 模型限流和 SSE 事件补发 |
| `CRM_MODEL_RPM` | 每个 provider + model 的每分钟请求数，0 为关闭 |
| `CRM_CONCURRENCY` | 批次内并发，默认 4 |
| `CRM_JUDGE_MODEL` | 裁判模型 |
| `LANGFUSE_HOST` / `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` | 追踪上报 |

## 目录

```text
agent/
  prompts/          系统提示词、业务 Skill 和基线模板
  scripts/          Python：上游环境桥接、工具、数据下载与快照、契约测试
  src/pi/           pi 循环、模型适配、会话存储
  src/agent/        共享提示词和工具，以及对照实验运行器
  src/harness/      单题、批量、队列、错因标记
  src/sandbox/crm/  题库、评测集、环境进程、快照浏览
  src/              api/ · cli/ · store/ · obs/
web/                Next.js 前端：对话与溯源、选题运行、结果对比
data/               不入库：题库与快照、上游源码、Python 环境
```

</details>
