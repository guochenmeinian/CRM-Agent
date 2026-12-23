# pi 执行架构

一次请求由 [runner](../agent/src/pi/runner.ts) 装配环境与会话，[loop](../agent/src/pi/loop.ts) 处理模型事件和终止条件，[ToolSession](../agent/src/pi/tool-session.ts) 管理本轮各工具能读取的数据。实际计算、查询与展示的例子见[工具与 Skill](tools.md)。

## 分层

```mermaid
flowchart TB
    subgraph L1["入口"]
        WEB["网页：对话 / 单题 / 批次"]
        CLI["命令行批量评测"]
    end
    subgraph L2["运行管理 · harness/"]
        RUN["单次运行：创建、保存、推送事件"]
        BATCH["批次：排队、并发、断点续跑、汇总"]
    end
    subgraph L3["Agent · pi/"]
        PROMPT["提示词"]
        LOOP["pi Agent 执行循环"]
        LOCAL["字段目录 / Skill / DuckDB / 图表"]
        RESULTS["数据集引用与来源"]
    end
    subgraph L4["CRM 环境 · Python 子进程"]
        TOOLS["Salesforce SOQL / SOSL"]
        JUDGE["官方判分与模拟用户"]
    end
    LLM["模型 API"]
    SF[("在线 Salesforce")]
    WEB --> RUN
    WEB --> BATCH
    CLI --> BATCH
    BATCH --> RUN
    RUN --> LOOP
    PROMPT --> LOOP
    LOOP <--> LLM
    LOOP <--> LOCAL
    LOCAL <--> RESULTS
    LOOP <--> RESULTS
    RESULTS <--> TOOLS
    TOOLS <--> SF
    LOOP -->|评测作答| JUDGE
    JUDGE -->|得分| RUN
```

PostgreSQL 保存运行记录、批次和会话状态，Redis 用于限流和事件补发，Langfuse 记录追踪。

## 一次运行

[系统图、执行循环和上下文图](../README.md#系统架构) 展示各层依赖。下面按实际调用顺序说明一次回复如何离开 Pi。模型使用原生函数调用，作答时直接返回文本。环境收到的是程序构造的 `respond` 动作。

| 模型输出 | 执行路径 | 是否提交给环境 |
|---|---|---|
| 原生工具调用，可带说明文本 | Pi 执行工具，ToolSession 记录来源，工具结果进入下一轮。截断的调用由 Pi 拒绝执行 | 否 |
| 正常结束、无工具且有非空文本 | `decideTurn` 提取文本，`finishTurn` 提交给环境。模拟用户继续提问时进入下一轮 | 是 |
| 无工具且文本为空、被截断或异常结束 | 在预算内提示重试，预算用尽返回具体原因 | 否 |
| 报错或取消 | 结束执行，保留已有轨迹 | 否 |

例如用户问“英国订单总额是多少”，第一轮模型取数，第二轮按国家求和，第三轮回复“英国合计 220 美元”。只有第三轮文本提交给环境。如果输出在“英国合计 2”处因长度限制截断，系统在预算内要求重写完整答案，预算不足时返回截断错误。此检查只验证响应是否完整，营业额是否符合业务口径还需核对数据。

## 校验职责

| 位置 | 已实施的限制 |
|---|---|
| [查询预检](../agent/src/pi/query-guard.ts) | 对有明确元数据的简单查询检查字段可过滤性、SOSL 搜索能力、常见自定义字段误用和聚合别名排序。复杂子查询仍由 Salesforce 校验 |
| [跨表比较提醒](../agent/src/pi/comparison.ts) | 同一轮出现多张共享 ID 字段的非空分组表，且没有共同分析记录时，对单个 Salesforce ID 的回答至多提示一次。需保留一次分析和一次作答的预算 |
| [工具注册](../agent/src/pi/tools.ts) | 桥接工具白名单、Zod 参数校验、评测禁用绘图 |
| [会话执行器](../agent/src/pi/tool-session.ts) | 同一步只读上一步快照，拒绝重名、未知和过期引用 |
| [分析引擎](../agent/src/agent/tools/sql.ts) | 单条只读查询、函数限制、禁用外部访问、超时与行数限制 |
| [结束判断](../agent/src/pi/turn.ts) | 区分可提交回复、工具、重试和终止，步数由调用方控制 |

尚未实现的覆盖范围传播、答案证据校验、用户级授权和后台报告见[代码实施计划](roadmap.md)。当前没有独立复核 Agent。

## 从查询到图表

假设要按国家统计三笔同币种订单。用户只描述分组口径和展示方式。以下流程演示明细已取回后的计算。大批量数据应优先在 Salesforce 执行 GROUP BY。

```mermaid
sequenceDiagram
    participant A as Agent
    participant T as 工具执行器
    participant P as PostgreSQL
    participant W as 网页
    A->>T: 查询国家和订单金额
    T->>P: 按会话保存明细
    T-->>A: 返回 orders 三行预览
    A->>T: SQL 按国家求和，输出 by_country
    T->>P: 读取明细，写入两行汇总
    T-->>A: 英国 220，美国 300
    A->>T: 柱状图，引用 by_country
    T-->>W: 图表及查询、计算、绘图的依赖关系
```

[ToolSession](../agent/src/pi/tool-session.ts) 在同一轮工具调用前冻结可读的数据集目录。每个查询声明独立的输出名，重名会报错，下一轮才可读取。DuckDB 从查询语法树提取实际引用的表名，按当前会话加载，执行后释放。真实存储键仅供服务端使用。

[存储实现](../agent/src/agent/tools/store.ts) 按线程和随机键联合读取。网页使用 PostgreSQL 的 crm_results 表，单份 JSON 上限 8 MiB，写入 24 小时后拒绝读取。启动时及每 15 分钟清理过期数据，删除对话同步清除数据集。无数据库时使用最多 64 MiB 序列化数据的进程缓存，按写入顺序淘汰。批量评测每题独享内存实例。旧版内联结果不迁移，旧对话可查看，引用缺失时需重新取数。

数据集 TTL 不覆盖历史消息、工具预览或图表。会话隔离依赖服务端传入的线程，外部部署仍需校验登录身份和线程归属。

## 代码位置

| 模块 | 职责 |
|---|---|
| `api/server.ts`、`cli/eval.ts` | 入口：网页（SSE）与命令行 |
| `harness/run.ts` | 跑一题或一轮对话，生成记录 |
| `harness/batch.ts`、`queue.ts` | 批量执行与汇总、网页批次队列 |
| `pi/runner.ts` | 打开环境、加载提示词、恢复并保存会话 |
| `pi/loop.ts` | pi 工具适配、事件订阅、轮数限制、提交答案 |
| `pi/turn.ts` | 独立判断回复是否完整，不读取工具或会话状态 |
| `pi/tool-session.ts` | 在并行调用前固定可见结果，预留名称，保存数据集引用 |
| `pi/tools.ts`、`agent/tools/skills.ts` | 工具白名单、参数及 Skill 目录 |
| `agent/tools/sql.ts` | DuckDB 语法树校验、数据集加载与计算 |
| `agent/tools/store.ts` | 来源解析、数据集读写与生命周期 |
| `pi/model.ts` | 模型配置、重试与限流 |
| `agent/graph.ts` | 对照运行器的状态与节点 |
| `harness/runners.ts` | 按配置选择运行器 |
| `scripts/crm_env.py` | 每次运行一个子进程，通过 JSONL 接入上游环境、工具和判分 |

追问保留历史消息和表引用，并重新装配当前系统提示和工具声明。参见[对照运行器与历史实现](comparisons.md)。

| harness | 提示词 | 动作 | 用途 |
|---|---|---|---|
| `crm-pi`（默认） | `agent/pi.md` | pi 原生工具调用与业务 Skill | 对话、评测 |
| `crm-core`（LangGraph 对照） | `agent/pi.md` | 原生工具调用、按需 Skill、结果分析 | 对话、评测 |
| `crmarena-react` | `prompts/baseline/`，上游原文，运行时与上游逐字比对 | 每步一条 `<execute>` 或 `<respond>` | Baseline |

## 提示词

系统提示词和 Skill 正文在 `agent/prompts/`。模型首轮能看到工具定义与对象名，字段详情和 Skill 正文按需加载。

| 文件 | 内容 |
|---|---|
| `agent/pi.md` | 自定义工具用法、时间、作答格式、对象目录、任务规则 |
| `agent/audience-*.md` | 面向员工，或面向客户（含保密规则） |
| `agent/answer-*.md`、`time-chat.md` | 评测只给答案；对话给完整回复，并说明数据覆盖的日期 |
| `skills/*.md` | 销售、工单和报价的核对方法 |
| `baseline/*.md` | 上游 6 个 ReAct 变体，由 `export_prompts.py` 导出 |

对象目录由 `make crm-index` 从 Salesforce 生成，存放在 `data/crm/`。本地工具定义在 [tools.ts](../agent/src/pi/tools.ts)，远程工具由 [crm_tools.py](../agent/scripts/crm_tools.py) 适配。

## 状态与可靠性

- **对话恢复**。pi 在一次网页请求的 Agent 循环返回后，把消息、下一个编号和数据集引用写入 `pi_threads`。进程在请求中途退出时，该轮无法逐步恢复。LangGraph 对照运行器仍保留节点级 checkpoint。删除对话会清理两类会话记录及数据集。
- **批次队列**：题号和参数写入 `batches.report.job`。Worker 持有 PostgreSQL advisory lock，每次处理一个批次，重启后跳过已完成的题。
- **限流**：每次模型请求先从 Redis 申请 60 秒滑动窗口额度，键为 provider + model。Redis 不可用时请求失败。模拟用户和裁判不经过限流。
- **事件补发**：每次网页运行最多保留约 1,024 条事件，最后写入后 10 分钟过期。浏览器断线后用游标补取。
- **追踪**：pi 为模型调用与工具执行生成 Langfuse observation，只记录用量、状态、长度和错误码，不含查询结果和消息正文。
- **错因标记**：[diagnostics.ts](../agent/src/harness/diagnostics.ts) 为未满分的题标记超时、429、无效动作、查询错误等现象，不影响得分。

没有配置 `DATABASE_URL` 时，记录和 checkpoint 存在进程内存。

## 运行中的对话与断线恢复

[运行管理](../web/src/components/chat/liveRuns.ts) 持有活跃请求，[会话视图](../web/src/components/chat/useSession.ts) 按键订阅。新对话以临时键启动，收到 status 后改用实际运行 ID。追问继续使用原会话键。结束事件只更新所属记录和历史列表，后台完成不会强制跳走，也不会把回答追加到当前打开的其他会话。

1. 在 Chat 提交问题 A，收到工具事件后打开 Evaluation，再点 Chat。应恢复 A 的步骤与文本。点击 New chat 提交 B，两条任务均可从 In progress 进入，停止操作只作用于所选运行。
2. 首个游标到达后，浏览器将当前问题、步骤、工具预览和游标保存在同一标签页的 sessionStorage。正常完成后移除对应临时快照。关闭标签页会丢失该恢复入口，仍可从已保存的历史记录读取结果。
3. 流中断、已有游标后 30 秒没有新数据，或同一标签页刷新时，浏览器向 `/api/v1/runs/replay` 发送流标识与游标，按顺序补取后续事件，每页最多 128 条。空页等待约 1 秒，最长尝试 10 分钟。游标过期后尝试按运行 ID 查找已保存记录。
4. 首个游标前断开、浏览器禁用存储或超出配额、Redis 未配置或历史被裁掉，都可能无法恢复完整过程。连接恢复不提供进程崩溃后的逐步续跑。多用户部署还需要对浏览器存储、用户退出时清理及事件回放实施访问控制。

可使用装有 Chromium 的 Python Playwright 环境运行 `python agent/scripts/test_chat_sessions.py`。默认连接本地 3000 端口，以可控事件模拟两场会话，断言中断与刷新不会发起第三次推理。真实 Redis 回放另见 [Redis 集成测试](../agent/test/redis.test.ts)。

## 上下文预算

[pi 循环](../agent/src/pi/loop.ts) 在每次模型调用前通过 `transformContext` 构建请求视图。它只更换工具结果的文本，保留消息顺序、角色和调用 ID。完整消息仍用于会话保存、轨迹和后续请求。工具返回给模型的初始预览本身也可能截断，与这一步历史压缩独立。

1. 按系统消息（含工具定义）及其余消息的角色与内容序列化后的 UTF-8 字节数除以 3，逐条向上取整。默认 `CRM_CONTEXT_BUDGET=16000`，0 表示关闭历史预览压缩。该值只控制 pi 路径，不能保证请求符合各模型的上下文窗口。
2. 保留最近两条 assistant 消息和它们之后的所有消息。更早的工具结果只有在单个文本块至少 512 字符、调用成功、内容是记录列表且数据集引用仍在有效期内时，才可能被缩短。摘要记录引用、总行数、首行最多 30 个字段及回读方式。按时间顺序处理，低于预算即停止。
3. 用户要求、原始工具调用、非行集结果和错误消息保持原样。尚未实现自动抽取已确认业务事实、任意历史检索或强制截断。内存淘汰可能使引用提前失效，工具会提示重新查询。
4. 在 Langfuse 的 generation 元数据 `context` 中查看预算 budget、估算值 before 和 after、替换条数 compacted 以及是否仍超预算 overBudget。对照时固定任务、工具和模型，单独报告真实输入 Token、得分及回读次数。
