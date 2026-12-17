# harness 设计

官方 ReAct 是基线，我们在它上面逐层演进出三个执行 agent 变体（登记在 `agent/src/harness/agents/index.ts`），在同一套题、同一个模型（`gpt-5.4-mini`）、同一套官方判分下逐层对比，量化每一层多通过了几道题、多花了多少 token 和时间。题集划分见 [task-sets.md](task-sets.md)。

| # | 变体 | 做了什么 |
|---|---|---|
| 1 | `official` | AppWorld 官方 ReAct Code Agent 原样，代码里调 `complete_task` 交卷 |
| 2 | `react` | 解耦交互与交卷：回复 `<output>/<message>` 结束，评测适配器 `/oa/submit` 代交，对话和评测共用同一套执行逻辑 |
| 3 | `plan` | 规划 agent 先写任务说明（明确数据来源、歧义与是否要答案），只读子任务按依赖并行查并通过结果表只传事实，最后单个子 agent 串行完成写操作和答复 |

## 1. 先看基线错在哪

官方 ReAct 基线（`gpt-5.4-mini`）在验证集抽样的 15 道题上通过 7 道，失败的 8 道里没有一道是 Python 语法写错或 API 不会调，全部集中在**题目理解**和**跨应用数据来源**：

| 题 | 题面 | 错在哪 |
|---|---|---|
| `3ab5b8b_1/2/3` | Download all the songs from my Spotify playlists / song library / album library that I have liked | 三个变体分别要播放列表、歌曲库、专辑库里点过赞的歌，agent 没有严格区分"哪个库" |
| `50e1ac9_2/3` | top 6 most played edm / top 3 indie song titles from across my Spotify … | "across my Spotify" 要把几个库合起来再排序，agent 漏了数据来源 |
| `df61dc5_1/3` | Like all the venmo transactions … to and from my roommates / coworkers | "roommates""coworkers" 是 `phone` 通讯录里的关系，agent 直接去 Venmo 里按名字搜 |
| `530b157_2` | Joseph paid for my grocery … | 金额取错，10 条测试过了 9 条 |

因此 harness 要加的不是"更会写代码的提示词"，而是把题目读准、把该查的数据源列全、把查询过程与最终写操作的上下文隔离开的结构。

## 2. `react`：交互与交卷解耦

官方 agent 必须在代码里调用 `apis.supervisor.complete_task(answer=...)`，而自由对话需要助手给用户回一句自然语言，所以 `react` 变体改成回复 `<output>答案</output><message>给人看的话</message>` 结束，提示词只改示范题的最后一步和交卷注意事项，其余和官方一字不差。

评测适配器（沙盒镜像的 `/oa/submit`）按 `complete_task` 的写法把 `<output>` 写回当前任务再调用官方判分，训练集和验证集的 147 道官方标准解法经适配器代交后 147/147 全部通过，判分与官方完全一致。系统细节见 [architecture.md](architecture.md)。

## 3. `plan`：任务说明、并行查询与结果表隔离

```
plan
├─ 规划 agent       读题面、主角信息和各应用简介，不写代码，输出 JSON 任务说明（不合格自动纠错重写一次，仍不合格退回 react）
├─ 只读子 agent ×k  最多 3 个，各自全新上下文，按 needs 依赖并行查询（变量名加子任务前缀，代码在沙盒队列里串行执行）
└─ 最后子 agent     读任务说明和结果表（看不到前面子 agent 的代码和推理），串行完成全部写操作并回复 <output>/<message>
```

任务说明结构（`agent/src/harness/agents/plan/spec.ts`），以 `df61dc5_1` 类跨应用题为例：

```json
{
  "goal": "like every Venmo transaction in the current year involving my roommates",
  "sources": [
    { "app": "phone", "what": "contacts where relationship is roommate → emails / phone numbers / names" },
    { "app": "venmo", "what": "all pages of transactions in the ongoing year involving those roommates" }
  ],
  "ambiguities": ["roommates are defined by relationship in phone contacts, not by Venmo transaction notes"],
  "subtasks": [
    { "id": "q1", "kind": "read", "do": "look up all contacts with relationship roommate in phone", "needs": [] },
    { "id": "q2", "kind": "read", "do": "page through all Venmo transactions this year to/from q1 roommates", "needs": ["q1"] },
    { "id": "final", "kind": "final", "do": "like each matching Venmo transaction from q2", "needs": [] }
  ],
  "answer": null
}
```

几个关键取舍：

- **`sources`、`ambiguities` 与 `answer: null`**：专门对准最常见的三类错——跨应用找错数据源、混淆相似集合、给只要求改数据的操作题画蛇添足填返回值（当 `answer` 为 `null` 时，注入给最后子 agent 的说明会明确要求 `<output>` 留空）。
- **只传事实的结果表（Board）**：子 agent 之间不传对话和代码，每个只读子任务的 `<output>` 汇总成结果表的一行（`- q1 (...): ...`），最后做修改的子 agent 只看到几百 token 的干净事实。
- **单向依赖 `needs` 与单写者**：`needs` 只能引用排在前面的 `read` 子任务，天然无环，调度就是每个只读子任务一个 `Promise`、先等上游 `Promise` 完成。一道题共用一个有状态 IPython 沙盒，所以模型思考并行、沙盒 `/execute` 排队互斥，所有写操作收敛在最后一个 `final` 子 agent，避免并发改库冲突。

## 4. `holdout` 实测对比

在固定留出集 `holdout`（15 道题，5 个场景 × 3 个变体）上用 `gpt-5.4-mini` 对 `react` 和 `plan` 各跑两轮（每个变体共 30 题次、198 条单元测试）：

| 指标 | `react`（两轮合计） | `plan`（两轮合计） |
|---|---|---|
| 通过的题数 | 7 / 30（6 + 1） | **15 / 30**（8 + 7） |
| 通过的单元测试 | 137 / 198（69%） | **160 / 198（81%）** |
| 只错在给操作题多填了答案 | 7 道（2 + 5） | **1 道**（1 + 0） |
| 第一步就拒绝或空回复放弃 | 4 道 | **0 道** |
| 每题平均 token / 耗时 | 约 6 万 / 约 30 秒 | 约 13 万 / 约 55 秒 |
| 两轮模型费用 | \$0.26 + \$0.22 | \$0.75 + \$0.58 |

主要结论：

- **单轮 15 题方差很大，看多轮单测通过率才稳**：同一个 `react` 两轮通过题数差了 5 道（6 → 1），几乎全是因为给"导出笔记""转账"这类纯操作题在 `<output>` 里填了 ID 或金额；至少跑两轮并同时看单元测试通过数才能区分真改进和随机波动。
- **`plan` 涨分主要来自两处结构设计**：一是规划阶段先判定 `answer: null`，把操作题误填答案从 7 道压到 1 道；二是说明里显式写出数据源（如 `df61dc5` 先去通讯录按关系找室友），该场景 `react` 两轮 0/6，`plan` 达到 4/6。
- **代价与边界**：`plan` 每题 token 约是 `react` 的 2.2 倍，墙钟时间约 1.8 倍；仍有两类错单靠规划没解决——流派聚合漏源（`50e1ac9`）和细粒度金额/集合理解偏差（`530b157_3`、`3ab5b8b_3`）。

## 5. 预留的可扩展底座

代码库里已经留好了往后继续叠加两层的干净接口，无需改动现有循环：

- **基于真实库 diff 的独立核对**：沙盒镜像的 `/oa/changes` 与 `agent/src/sandbox/appworld/changes.ts`（`changesSince` / `changesBrief`）已能算出任意一步前后的表级增删改摘要，可直接接入只读核对 agent 在交卷前拦截漏改或误改。
- **零泄漏的跨题经验演进**：`agent/src/sandbox/appworld/sets.ts` 已固定分出互不重叠的 `learn`（30 题）、`holdout`（15 题）和 `test`（60 题，其中 Gmail / Todoist / Splitwise 仅在 `test` 出现），可直接用来检验跨题总结手册在未见应用上的泛化。
