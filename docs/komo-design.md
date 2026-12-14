# komo harness 设计

komo 只有一套 harness，它的 runtime、上下文、编排参照 OpenMausBot（拆解见 [openmausbot-notes.md](openmausbot-notes.md)）。会话分两种模式：

- **Lab**：接 AppWorld，不绑定用户，没有记忆和触发器，用来练多轮交互和跑 benchmark；
- **Personal**：绑定用户，有记忆、定时任务和回访，执行层接真实的 MCP 工具。

两种模式共用同一个 runtime、同一个调度 Agent 和同一个执行 Agent，区别只在三处：上下文里放哪些分段，开不开记忆和触发器，执行层接哪个后端。

## 分层

```
输入：用户消息 · 定时任务 · 回访 · 长任务结果
└─ runtime        事件进收件箱 → admit 决定开一轮、排队还是并进当前轮 → 每轮一个 turn id，可取消 → 事件日志
   └─ context     按分段拼系统提示词（稳定段 + 可变段）；每轮在用户消息前加时间、召回结果
      └─ 调度 Agent  和人说话；输出 <reply> <ask> <notify> <task> <later> <remember>
         └─ <task>
            └─ 执行 Agent（harness 主体）  ReAct + 反思 + 交卷前检查，只认任务文字，无状态
               ├─ AppWorld 后端    Lab：写 Python 调 apis.*，按数据状态判分
               └─ MCP 后端         Personal：调用户接入的 MCP 工具
```

| 层 | 参照 OpenMausBot | Lab | Personal |
|---|---|---|---|
| runtime | `admission.ts` 的 `admit`，`steer-queue.ts` 的排队与合并，`dispatchClaimId` | 开 | 开 |
| context | `system-prompt.ts` 分段，`prompt-split.ts` 稳定段 / 可变段，`turn-clock.ts` | 人设、应用列表、AppWorld 时间 | 人设、关于我、记忆、启用的定时任务、未完成的事 |
| 记忆 | `workspace.ts` 的 `MEMORY.md` 与 `memory_update`，`memory-capture.ts` 轮后抽取 | 关 | 开 |
| 触发 | `routines.ts`、`check-backs.ts` | 关 | 开 |
| 执行 | `agents-result.ts` 截断工具输出，`agents-bridge.ts` 的 `find_tool` | AppWorld 后端 | MCP 后端 |

## 一次会话的数据

```json
{"id":"s_8f2","mode":"personal","user":"u_arist","title":"周末安排",
 "executor":"react+reflect","model":"turing/gpt-5.4-mini","created_at":"2026-12-14T10:03:00"}
{"id":"s_1c9","mode":"lab","task_id":"530b157_1","executor":"react+reflect","model":"turing/gpt-5.4-mini"}
```

Lab 会话带 `task_id`，借这道题的世界；Personal 会话带 `user`，读写这个用户的记忆。

## 上下文分段

```
稳定段
  persona        你是 komo，<用户名> 的个人助手（Lab：AppWorld 里 <supervisor> 的助手）
  actions        <reply> <ask> <notify> <task> <later> <remember> 的用法；花钱和对外发消息先 <ask>
  apps           能用的应用（Lab：AppWorld 9 个应用；Personal：已接入的 MCP 服务）
  memory-rules   什么时候写记忆（只在 Personal）
可变段
  clock          现在是 2026-12-14 周一 10:03（Lab 用题目时间）
  about-me       用户自己写的介绍（只在 Personal）
  memory         MEMORY.md 前 200 行（只在 Personal）
  routines       启用的定时任务，最多 6 条预览（只在 Personal）
  outstanding    派出去还没结束的任务
```

可变段一变就放进下一条用户消息前面，稳定段不变，保住缓存。

## 界面

顶部切换 Personal / Lab，两边的对话组件和样式共用：
- Personal 是主界面：对话加右侧的记忆和定时任务面板；
- Lab 是现在的界面：对话、评测、批量评测三页不变。

## 分阶段

| 阶段 | 做什么 | 做完的标准 |
|---|---|---|
| 1 | 会话加 `mode`；runtime 抽出 `admit`、排队、turn id、事件日志；context 改成分段拼接；Lab 行为不变 | 现有测试全过；Lab 对话和评测结果和改之前一样 |
| 2 | 界面顶部切换；Personal 页：只有调度 Agent，没有应用，能对话 | 网页能在两种模式之间切换，Personal 能聊天，记录分开存 |
| 3 | Personal 记忆：`MEMORY.md`、`<remember>`、轮后抽取（证据必须是用户原话）、注入可变段、记忆面板可编辑 | 10 条记忆用例（照 OpenMausBot `evals/dream` 的格式）；跨会话问"我住哪"能答对 |
| 4 | 执行层的 MCP 后端：执行 Agent 用同一个循环调 MCP 工具，工具多时用 `find_tool` | 接一个文件系统 MCP，Personal 里"把桌面上的 pdf 列出来"能做对 |
| 5 | 触发：定时任务、`<later>` 回访、`<notify>`、`<ask>` 卡片 | "每天 9 点提醒我看邮件"到点自动开一轮 |
| 6 | 长任务：`<task>` 可以返回"等回复"，事件到了再续跑 | 一个跨两轮的例子 |

执行层的改进（任务规格先行、交卷前看真实改动、`find_api`）始终在 Lab 上用固定的 60 题量化，Personal 直接受益。
