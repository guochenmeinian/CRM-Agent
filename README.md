# oa-gym-pi

这是一个基于 [pi](https://github.com/earendil-works/pi) 二次开发的企业多 Agent 助手，员工用一句话提出需求后，调度 Agent 会把需求拆成子任务交给 HR、ITSM、CSM、Calendar 四个系统的业务 Agent 去完成。沙盒和测试题来自 [EnterpriseOps-Gym](https://github.com/ServiceNow/EnterpriseOps-Gym)，每道题用题目自带的 SQL 检查最终的数据库状态来判分。

![对话](docs/images/chat.png)

## 场景

一家 100 人的公司有 HR、ITSM、CSM、Calendar 四个系统，员工用自己的身份登录后，每个系统按他在该系统里的角色给出权限。

例如 Karen Watkins 说"Robin 离职了，开个 HR case，再开一张 IT 工单写上 case 号，约个离职面谈"，助手会按下面的步骤完成：

| 步 | 调度 Agent | 业务 Agent |
|---|---|---|
| 1 | `delegate(hr, "给 Robin Monroe 开离职 case")` | HR：查人 → 建 case → `report {case: "HRC0001234"}` |
| 2 | `delegate(itsm, "开工单", {hr_case})` ‖ `delegate(calendar, "约离职面谈")` | 两个并行 |
| 3 | 汇总回答员工 | |

## 做了什么

- **多 Agent 编排**：调度 Agent 只有 `delegate` 一个工具，它把互不依赖的子任务在同一步并行发出，把需要上游结果的子任务等 report 回来后带着结果再发，并在分不清请求归哪个系统时先向员工确认。
- **业务 Agent**：每次分派都从全新的上下文开始，只能看到自己系统的工具，完成后通过 `report({status, summary, facts})` 交回结果，没有交回就结束时会接着它自己的上下文被提醒补交一次。
- **按需加载**：业务 Agent 一开始只拿到本系统每个工具一行的目录和几个常用查询，再通过 `load_tools` 加载要用的工具和业务 skill，首步上下文因此从全量工具定义的约 2 万 token 降到中位数约 5.8k token，缓存命中率约 84%。
- **上下文压缩**：每个 Agent 都会去掉工具结果里的外壳和空字段并把较早轮次的大结果折叠成一行占位，调度 Agent 只看业务 Agent 交回的 report，所以长对话的输入 token 不会一直增长。
- **校验与安全**：调用未加载的工具、填错参数名、写入没有查到过的邮箱和编号，或者把已经成功过的写操作原样再做一遍的请求会在员工确认之前被拦下，写操作执行前需要员工在界面上批准，业务 Agent 改过数据库并报告完成后由只读的复核 Agent 按员工请求自己列出动作清单逐项查库，发现问题就退回修改，每次分派最多退回两次。

## 架构

```mermaid
flowchart LR
  web[web · Next.js] -- HTTP + SSE --> api
  subgraph agent[agent · Node]
    api --> team[调度 + 业务 agent]
    team --> harness[harness · agent 循环]
    harness -- callTool --> sandbox[sandbox · 建库 / 判分]
  end
  sandbox -- MCP --> gym[(gym 容器 × 7)]
  api --> pg[(Postgres)] & redis[(Redis)]
  harness -. OTel .-> lf[Langfuse]
```

harness 和 sandbox 之间只通过工具列表和 `callTool(name, args)` 交互，所以 harness 不需要知道背后是哪个系统。每个会话会按种子 SQL 新建一套数据库并在删除会话时一起删掉，评测时每道题也单独建库并在跑完后删掉。模型输出、工具调用、分派和 report 都通过 SSE 实时推给前端。每层的取舍和实测数据见 [docs/architecture.md](docs/architecture.md)。

## 技术栈

| 部分 | 用的 |
|---|---|
| agent | TypeScript、Node 22、[pi](https://github.com/earendil-works/pi)（`pi-agent-core` / `pi-ai`）、Fastify |
| 模型 | 任意 OpenAI 兼容接口（DeepSeek、GPT、Claude、Qwen …） |
| 前端 | Next.js 15、React 19 |
| 存储 | Postgres（会话、评测、库登记）、Redis（会话锁、缓存） |
| 可观测 | OpenTelemetry → Langfuse |
| 沙盒 | EnterpriseOps-Gym，每个系统一个 MCP 服务 |

## 可观测

在 `.env` 里设置 `COMPOSE_PROFILES=obs` 会同时启动 Langfuse（http://localhost:3100），每次对话和评测都会记成一条 trace，分派、工具调用、token 和耗时都可以逐层展开查看。

![Langfuse](docs/images/langfuse.webp)

## 快速开始

```bash
cp .env.example .env                 # 填一个模型的 key
make gym-data                        # 下载题目和种子库到 data/gym（Node ≥ 22）
docker compose up -d --build         # http://localhost:3000
```

`make dev` 以开发模式启动并挂载源码热重载，`make down` 停止所有服务。

## 评测

```bash
docker compose exec agent node dist/cli/eval.js --sample 20     # 不给 --sample 跑全部
python3 agent/scripts/failures.py <tag>                         # 列出失败题没过的 SQL 检查，并按失败类型汇总
```

题池共 206 道题，包括 HR 90 道、CSM 64 道、ITSM 49 道、Calendar 1 道和 2 道自建的跨系统题。官方题里建库失败、SQL 本身报错、什么都不做就能通过或者写死了无法预知的新编号的题会被质检脚本 `npm run preflight` 标出来，不进题池。评测时每道题都会新建一套数据库并让出题员工登录，跑完后用题目的 SQL 检查判分，所有检查都通过才算这道题做对。网页 `/eval` 可以发起评测、逐题对比和回放执行过程。

### 题目考什么

每道题是员工的一句需求加上一组判分 SQL，判分只看 Agent 跑完以后数据库的最终状态，不看它调用了哪些工具、按什么顺序调用，也不看它最后怎么回答员工，所以同一道题可以有很多种做法，只要最后的库对就算对。每条 SQL 都是 `SELECT COUNT(*) ... = 期望值` 的形式，一道题通常有 4 到 6 条，分别检查一条记录的某几个字段，因此它考的是能不能在企业系统里把一串写操作一次做全、做对。下面是几道典型的题：

| 系统 | 员工的需求（节选） | 判分 SQL 检查的内容 | 难在哪里 |
|---|---|---|---|
| ITSM | Gregory 的 SAP 数据库工单解决了，更新工单后分别通知 service manager、Gregory 和处理组的 manager | 工单状态是 resolved，三条通知的收件人和正文各恰好一条 | 两个 manager 的邮箱题面没给，要沿着工单到服务再到负责人、工单到处理组再到组长两条链查出来，同一条通知发了两遍也算错 |
| CSM | 把 Stark Industries 在英国首都总部那张 PA-3220 的工单优先级调到最高级的下一档，转给二线支持组的第一梯队 | 工单优先级是 high，处理组是 CSM Tier 2 Support，联系人是 Tonya Stevens | 题面故意绕着说，要先把"英国首都"对应到 London，把"最高级的下一档"对应到 high 而不是 critical |
| Calendar | 在 Dev 日历上建一个全天的 Code Freeze 专注时间，事件颜色用背景色 #e1e1e1 对应的颜色编号，日历用 3 号配色 | 事件的类型、颜色编号 8 和自动拒绝的回复语，日历的颜色编号、前景色和背景色 | 颜色编号要先查调色板反推，日历除了编号还要把前景色和背景色一起写进去 |
| HR | 新建一个员工过渡的生命周期服务，带上新的主题分类、主题明细、服务模板和审批规则，再用它给 Stephanie 开一个高优先级的 case，派给有对应技能的人 | 分类、明细、模板、服务、规则、case 和处理人技能共 9 条 | 配置链有先后依赖，前面一环建错或者漏掉，后面引用它的记录全部对不上 |
| ITSM | Enterprise Email 服务要下线，相关的服务项不再支持，把未关闭的工单关掉，服务负责人做离职处理 | 服务和它的 2 个服务项都是 retired，没有未关闭的工单，负责人账号停用 | 一句话里藏了四个动作，服务项要逐个下线，"负责人离职"要落到用户账号上 |

### 难点和对策

从失败题的 SQL 来看，绝大多数没过的检查都是期望 1 条、实际查到 0 条，也就是要么漏做了一个动作，要么做了但某个字段的值不对，真正写错表或者写多了的很少，没过的检查里最常见的对象是通知和 HR case。按原因归纳，主要有下面几类：

| 难点 | 例子 | 对策 |
|---|---|---|
| 隐含的动作 | 改了 case 状态以后系统规则要求通知员工，下线服务时服务项也要一起下线 | 业务 Agent 动手前先把员工原话拆成一行一个动作的清单，每个系统的 skill 写明常见的后续动作，复核 Agent 不看业务 Agent 的说法，自己按原话再列一遍清单逐项查库 |
| 要多跳查找的人和记录 | "处理组的 manager"、"服务负责人"、"组里第一个有某技能的人" | 写操作参数里的邮箱和编号必须在原话或者查到的结果里出现过，否则先不执行，逼业务 Agent 先查出真实的值，查询结果为空时提示它换个查法 |
| 枚举值和工具默认值 | HR case 默认优先级是 moderate，`send_notification` 的类型默认是 other，知识文章的关联用途分 suggested、applied 和 resolution | 每个系统一份精简的 skill，只写状态流转、枚举值和会悄悄出错的默认值，只从系统规则和工具说明整理，不看题目和判分 SQL |
| 多步配置链 | HR 新服务要按分类、明细、模板、服务的顺序建，最后才能开 case | skill 里写明建立顺序，交回前重新查一遍每条记录 |
| 重复写入 | 并行发完通知后又补发一遍，判分要求恰好一条却查到两条 | 同一次分派里一模一样的写操作成功过一次，再调就先不执行并告诉它上次的结果，真要再做一次时再调用就放行 |
| 题面绕着说 | "最高级的下一档"、"英国首都" | 交给模型理解，复核 Agent 只认能用原话逐字佐证的问题，避免它把自己的理解当成标准 |
| 题目本身的缺陷 | SQL 里写死了新建记录的编号，种子库建不起来 | 质检脚本标出来，不进题池 |
| 时间 | 模型把"从 9 月 1 日起"理解成第二年 | 沙盒时钟固定在公司日期，提示词里的"今天"也是同一天 |

## 代码

```
agent/src/
  agents/    调度和业务 agent、delegate / report、复核、写操作确认
  harness/   agent 循环、上下文压缩
  sandbox/   建库、MCP 工具、SQL 判分
  store/     Postgres / Redis
  obs/       OpenTelemetry trace
agent/prompts/  调度、业务 agent 和复核的提示词
agent/skills/   各系统的业务 skill（SKILL.md）
agent/scripts/  评测结果分析
web/         Next.js：对话 / 和评测 /eval
```

## 许可

代码使用 Apache-2.0 许可。EnterpriseOps-Gym 数据集使用 CC-BY-NC-4.0 许可，仓库里不包含数据，需要用 `make gym-data` 下载。
