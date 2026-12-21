# 执行架构

[架构图](../README.md) · [Prompt 与循环细节](baseline.md#2-prompt-怎么选) · [分层数据](datasets.md)

## 调用链

```text
web ──SSE──▶ api/server.ts ─┐
cli/eval.ts ────────────────┼─▶ harness/run.ts  runTask：一次运行 → RunRecord（存库、追踪、判分汇总）
harness/batch.ts ───────────┘        │
                                     ▼
                     agent/runner.ts  打开环境，编译图，按需接 checkpoint
                                     │
                     agent/graph.ts   agent → guard → tools / respond 循环
                                     │  JSONL RPC，每次运行一个子进程
                                     ▼
                     scripts/crm_env.py → 上游 ChatAgent（prompt）、ChatEnv / InteractiveChatEnv、Evaluator
```

只有一个 harness：`crmarena-react`。评测题和网页自由对话都走这条路径，区别只在于题目：自由对话用用户输入代替题目，不带 metadata，奖励恒为 0。

## 图的节点

| 节点 | 做什么 | 对应上游 `ChatAgent.act` |
|---|---|---|
| agent | 调模型，解析出一个动作，轮数 +1 | `completion()` + `message_action_parser` |
| guard | 无效动作回 `REACT_RULE_STRING`；开启扩展时预检 SOQL 字段 | `if action is None: … continue` |
| tools | 执行 SOQL/SOSL，整段结果放回上下文；开启扩展时也处理本地工具 | `env.step(execute)` |
| respond | 提交答案（单轮）或回复模拟用户（多轮），轮数清零 | `env.step(respond)` |

每个节点执行完都检查一次：结束了、或轮数用完，就停止。

## State

| 字段 | 含义 |
|---|---|
| `messages` | 发给模型的完整对话，从官方 system prompt 开始，只追加 |
| `action` | 最近一次解析出的动作 |
| `turn` / `steps` | 距上次 respond 的轮数（上游计数）/ 本次调用的模型调用次数（安全上限） |
| `end` / `done` / `reward` / `userTurn` | 最近一步的 `end_reason`、是否结束、奖励、模拟用户轮数 |
| `usage` / `calls` | 每步 token 用量、每次工具调用记录，只追加 |
| `results` | 扩展工具保存的查询结果 r1、r2…（关闭扩展时为空） |

所有字段都在 State 里，所以 checkpoint 能完整还原一个线程。网页运行（`tag=ui`）用根运行的 id 作为 `thread_id`：首轮从官方 prompt 开始；追问只追加一条用户消息，从上次的 State 继续。删除线程时，checkpoint 一起删除。

Checkpoint 存在 Postgres 的 `checkpoints*` 表里，没有数据库时存在进程内存中，服务重启就没了。批量评测不存 checkpoint：每题只跑一次，而且每个节点存一份完整对话，几千道题会让存储膨胀得很快。

## 追踪

[tracing.ts](../agent/src/agent/tracing.ts) 给每个节点生成一个 Langfuse observation：agent 是 generation（模型和 token 用量），tools 以 SOQL / SOSL / 本地工具名作为名称（成功与否、结果长度、错误码），guard 拒绝动作时标 WARNING。完整的查询行和消息不写进 span，它们都在运行记录里。

## 扩展（默认关闭）

[extensions.ts](../agent/src/agent/extensions.ts)，用 `--extensions` / `EXT=1` 开启：

- 在官方 system prompt 末尾追加一段本地工具说明；
- 查询结果存为 r1、r2…，模型只看到前 20 行和总行数，可以用 `read_result` 翻页，用 `compute` 做分组、计数、求和、平均和极值；
- `load_skill` 返回指标分析、线索评级、合规审查三份检查清单；
- guard 预检简单的 SOQL 投影字段，未知字段直接回给模型，不发到 Salesforce。

工具调用数包含本地工具；查询错误率只统计实际发到 Salesforce 的调用。SQLite 快照只用于网页浏览，不参与评测。
