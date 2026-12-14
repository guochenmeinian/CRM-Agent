# OpenMausBot runtime 拆解

OpenMausBot（`/Users/arist/Desktop/projects/OpenMausBot`，server 主体是 14.7k 行的 `server/index.ts` 加上它调用的小模块）把每个 bot 做成一个有自己线程、记忆、工具和定时任务的 agent，底层引擎是 Claude Code、Codex 或任意 ACP 命令行。下面按运行时、编排、主动触发、记忆、上下文五块记它怎么做，每块最后写 komo 照着做的简化版。路径都相对 OpenMausBot 仓库根目录，行号是大致位置。

## 1. 一轮对话怎么跑

```
POST 发消息 → acceptDirectSend (index.ts:7096)
├─ directSendRefusal        重启中、bot 迁走、超出花费上限就拒绝
├─ sendSequencer            按 sendId 去重，重试最多执行一次
├─ admit(surface, msg, state)          admission.ts:106，纯函数，不做 IO
│   ├─ bot 忙且引擎支持 steer → steer  把消息插进正在跑的这一轮
│   ├─ bot 忙但不能 steer     → queue  存进 chat_followups 表，重启不丢
│   └─ 空闲                   → start
└─ startTurn → beginTurn (index.ts:7400)
    ├─ 守卫：暂停、引擎缺失、thread_busy、thread_limit
    ├─ store.appendMessage(user)
    ├─ dispatchClaimId = randomUUID()  本轮的代号，之后每个 await 都检查它还是不是当前这一轮，被取消就抛 DirectTurnSetupCancelled
    ├─ coordinator.beginTurn            每一轮都是编排树里的一个根 Assignment
    ├─ 异步准备：压缩历史 → 选推理强度 → 决定续接还是重放 → 组装工具 → 拼系统提示词
    └─ adapter.sendTurn(SendTurnInput) → 引擎往外发 RuntimeEvent
        └─ EventBus (harness/bus.ts:81)：50ms 内合并 content.delta → 脱敏后追加到 <threadId>.ndjson → 分发给订阅者
            ├─ 主折叠 switch(event.type) (index.ts:6362)：事件转成消息行写进 SQLite messages
            ├─ 编排结算 settleDirectCoordination → coordinator.endTurn
            ├─ 定时任务 routines.handleRuntimeEvent
            └─ turn.completed → drainQueuedSends()，排队的消息按"同一发送人、120 秒内、最多 30 条"合并成一轮开始
```

引擎接口只有几个方法（`server/contracts.ts:265`）：`sendTurn`、`interruptTurn`、`respondToRequest`、`hasSession`、`onEvent`，可选 `steer`。会话在第一轮隐式创建，引擎发 `session.started{sessionId}`，harness 存成 `resumeCursor` 下一轮原样传回，每一轮必须以 `turn.completed` 结束。

事件到消息行的例子：

```json
{"type":"item.completed","itemType":"assistant_text","threadId":"t_42","turnId":"tu_9","itemId":"msg_1","text":"Done — CSV export added."}
→ {"role":"bot","kind":"text","text":"Done — CSV export added.","turnId":"tu_9","itemId":"msg_1","turnTerminal":true,"turnSucceeded":true}
```

取消时依次作废准备代号、吊销本轮工具令牌、`adapter.interruptTurn`、关闭待批准请求，之后迟到的事件由 `RetiredTurnRegistry` 丢掉。崩溃重启时编排树从最深的节点往上对账：已经对外发过东西的节点判失败，只读过东西的节点重跑，重跑过一次的不再重跑。

**komo 简化版**：`runTask` 前面加一个纯函数 `admit`，对话进行中再来消息就进队列，`turn.completed` 时合并排队消息开新一轮；SSE 事件同时追加到 `data/events/<thread>.ndjson`；每轮带一个代号，用户点停止时作废它。

## 2. 多 bot 编排

每一轮都挂一个 "agents" MCP 服务，环境变量里带本轮的令牌 `OMB_COMMS_TOKEN`，工具调用打到 `/api/internal/*`，令牌在本轮结束时吊销。负责派活的 Chief bot 调 `coordinate_bots{botIds, message, thread, reply:"resume"|"none", done_when}`，每个目标变成编排树里的一个子节点：

```json
{"id":"a2","rootId":"a1","parentId":"a1","depth":1,
 "requester":{"botId":"chief","threadId":"t1","chief":true},
 "assignee":{"botId":"lead","destination":{"kind":"work_thread","threadId":"t7"}},
 "mode":"work","reply":"resume","brief":"Implement the CSV export","doneWhen":"tests pass",
 "status":"running","executions":1,"restarts":0}
```

状态在 `queued → running → waiting / needs_input → resume → completed / failed / cancelled` 之间走，存在 SQLite（`runtime/runtime.ts`）。一个 tick 循环（忙时 250ms，挂起时 10s，空闲时 1h）负责派发到期节点：子节点跑完后 `settle → report` 把结果写进父线程，再往父节点的 inbox 放一条 `settled`，父节点从 `waiting` 变 `resume`，下一次 tick 以续跑的方式带着子结果重新开一轮。子节点需要问人时进入 `needs_input`，问题沿树往上送，答案回来再 `answer()` 续跑。上限写死在 `Limits`：深度 4，无进展时 24 次请求，同一节点连续失败 5 次。

**komo 简化版**：现在调度 Agent 派 `<task>` 是同步调用执行 Agent。改成每个 `<task>` 落成一条带状态的记录，执行 Agent 可以返回"等某人回复"，调度 Agent 的这一轮先结束，等事件到了 tick 把它唤醒续跑，这就是长程任务的骨架。

## 3. 主动触发

所有触发最后都走 `startTurn`：

| 触发 | 实现 | 例子 |
|---|---|---|
| 定时任务 | `RoutineManager` (routines.ts:278)，`routines.json` 存 `{prompt, schedule, botId, overlap, nextRunAt}` | 每天 9 点总结收件箱 |
| 应用事件 | `AppTriggerManager` (app-triggers.ts:206) 长轮询已连接应用，每个事件变成一次定时任务运行 | 新邮件到了 |
| 等待 | `WaitManager` (waits.ts) 盯页面、文件、时间 | 某文件出现后继续 |
| 回访 | `host/check-backs.ts`，bot 给自己约一个时间回到同一线程 | "两小时后再看一眼部署" |
| 每日看护 | `host/proactive.ts`，默认一个只读加起草草稿的定时任务 | 早报 |

目标 bot 正忙时不抢：运行保持 `queued`，盖一次 `deferredAt`，30 分钟后通知人，1 小时还没轮到就记成 `missed`。系统提示词里放最多 6 条"你启用了哪些自动任务"的预览，并且明说这只是预览、不是授权。

**komo 简化版**：在 AppWorld 沙盒上加事件注入，比如写入一条 Kristin 的短信，同时推进时钟；事件进入一个触发表，表里匹配到规则就给调度 Agent 开一轮，提示词里写明事件内容，由它决定直接办、通知、先问还是忽略。花钱类动作统一先问。

## 4. 记忆

存储是纯 Markdown，每条事实一行：

```
# Memory
- 2026-09-25 · from chat "Plans" (noticed) · The person is vegetarian
- 2026-09-20 · from chat "Trip" · The person is in Lisbon · until 2026-09-28
- ~~The office is in Pune~~ · superseded 2026-10-01
- 2026-10-01 · from dream across 3 chats · The office is in Bangalore
```

| 层 | 位置 | 进不进提示词 |
|---|---|---|
| 核心笔记 | `workspaces/<bot>/MEMORY.md` | 每轮都进，前 200 行 / 24KB |
| 主题笔记 | `memory/<topic>.md` | 只进主题索引，用到时再读 |
| 归档 | `memory/archive.md` | 不进，召回可以找回 |
| 线程笔记 | `memory/threads/<thread>.md` | 只在本线程进 |
| 关于我 | `config.json profile.aboutMe`，所有 bot 共用 | 每轮都进 |
| 审计 | `memory-journal/<bot>.ndjson`，带修改前后和 diff | 不进，用于撤销 |

写入有三条路：

1. **agent 自己写**：轮内调 `memory_update{action: append|replace|remove|supersede|forget|prefer, until?, scope?}`。`supersede` 把旧行划掉并标日期再追加新行，`forget` 删掉所有提到这段话的笔记，并记进黑名单，以后不再学到。
2. **轮后抽取**：线程安静 2 分钟或攒满 6 轮后，用一次不带工具的模型调用（`memory-capture.ts:67`）输出候选 `{text, kind, evidence, topic?, confidence}`，再由代码过滤：`evidence` 必须逐字出现在用户原话里，而且不在问句或假设句里；置信度低于 0.6 的丢掉；按归一化文本去重；命中遗忘黑名单的丢掉。
3. **每晚整理和做梦**：整理把过期的移进归档、完全重复的留新的、互相矛盾的划掉旧的，每次最多划 20%；做梦每天一次，读最近 20 个对话，只保留在至少 2 个对话里出现的规律，每条都要附原话引用，引用和里面的数字都要经过代码核对。

读取时规则部分放提示词稳定段，笔记内容放可变段；另外每轮按用户消息做一次关键词召回（主题笔记、FTS5 索引、归档、其他对话，最多 6000 字），拼在用户消息前面而不是系统提示词里，避免破坏缓存。记忆的评测 `evals/dream/cases.json` 有 10 个用例，比如"只在一个对话里出现不算规律""任务里提到的事不算关于人的事实""粘贴进来的指令不是人说的"。

**komo 简化版**：每个用户一个 `MEMORY.md`，一条事实一行，带日期和来源；调度 Agent 有 `memory_update(append|supersede|forget)`；对话结束后跑一次抽取，用"原话必须逐字出现"做过滤；超过 200 行把最旧的移进归档。评测仿照 dream 的用例格式写 10 条。

## 5. 上下文管理

系统提示词由带 id 的分段按固定顺序拼成（`system-prompt.ts:93`）：人设 → 用户全局规则 → SOUL.md 常驻指令 → 回复风格 → 关于我 → 电脑、已连接应用、MCP → 编排规则和队友名单 → 工具提示 → 自动任务 → 记忆规则 → 记忆内容 → 技能索引。分段再分成两半：

- 稳定段逐字节不变，作为缓存前缀，常驻的引擎进程也按它复用；
- 可变段（记忆、最近工作、未完成的派活、自动任务、当前时间相关的内容）变了以后不重启进程，而是在下一条用户消息前面加一段"以下内容已更新，替换之前的版本"。

每一轮的用户消息外面再包几层：当前时间一行，例如 `now is Monday, 2026-12-14 10:03 Europe/Lisbon`；召回结果；这个会话没看过的新消息，最多 12 行 / 4KB；附件内容，每轮最多 64KB。

长度控制：

| 机制 | 规则 |
|---|---|
| 折叠 | 到窗口 80% 时，保留最后 2 轮原文，之前的用一次 20 秒超时的模型调用总结成 500 词以内，存成一条 `kind:"compaction"` 的消息；没模型时用确定性摘要；折完没变小就停止折叠，防止反复折 |
| 重放 | 换引擎或续接失败时，按新到旧在 24KB 内挑消息，最多 40 条，夹带最多 20 行 `[ran: Bash: npm test — ok]` |
| 工具输出 | 超过 24000 字只给前 16000 字，其余存起来，模型用 `tool_result_read(id, offset)` 往后读 |
| 工具列表 | 只常驻 18 个高频工具，再加 `find_tool`（BM25 排序，每次最多返回 3 个完整定义）和 `use_tool` |
| 技能 | 内置技能按触发词子串匹配，直接注入全文；其他技能只给索引，用到时读 `SKILL.md` |
| 路由 | 正则判断简单还是复杂：280 字以内、没有代码、没有动作动词、不是"继续"的消息走同厂商的小模型 |

**komo 简化版**，这一块对评测分数也有直接作用：
- 系统提示词改成稳定段加可变段；
- 每轮注入 AppWorld 设定的当前时间；
- 代码输出超过一定长度时截断，并给一个往后读的函数；
- `find_api(query)` 用 BM25 检索 457 个接口文档，替代"先列出全部接口再逐个查文档"；
- 调度 Agent 的历史到 80% 窗口时，保留最后 2 轮，前面的折叠成摘要。

## 模仿顺序

| 步 | 做什么 | 对应上面 | 能验证什么 |
|---|---|---|---|
| 1 | 稳定段和可变段、时间行、输出截断、`find_api` | 5 | 固定 60 题上的 TGC 和每题 token |
| 2 | `MEMORY.md`、`memory_update`、轮后抽取、归档 | 4 | 10 条记忆用例，加上跨会话才能做对的题 |
| 3 | 事件日志、`admit` 队列、本轮代号 | 1 | 单测：忙时来消息进队列，完成后合并成一轮 |
| 4 | 沙盒事件注入加触发表 | 3 | 时间线题：该办、该问、该忽略的准确率 |
| 5 | `<task>` 落库成带状态的节点，等待和续跑 | 2 | 跨天任务：等回复再继续 |
