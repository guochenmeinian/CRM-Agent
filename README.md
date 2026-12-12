# oa-pi

这是一个基于 [pi](https://github.com/earendil-works/pi) 二次开发的代码 Agent，它替用户在九个日常应用（邮件、待办、备忘录、文件、通讯录短信、音乐、购物、分账、转账）里办事，做法是在一个有状态的 Python 沙盒里写代码调用这些应用的 API。沙盒和题目来自 [AppWorld](https://github.com/StonyBrookNLP/appworld)，每道题跑完以后用题目自带的单元测试检查最终的数据和答案来判分。

![对话](docs/images/chat.png)

## 场景

一位用户把自己所有应用的账号交给助手，用一句话交代一件事，例如"Kristin 前几天替我付了买菜的钱，按我们短信里说的金额在 Venmo 上还给她，备注 Groceries，再发短信告诉她 It is done."，助手会按下面的步骤完成：

| 步 | Agent 写的代码 | 看到的输出 |
|---|---|---|
| 1 | `apis.supervisor.show_profile()`、`show_account_passwords()` | 用户是谁，以及每个应用的密码 |
| 2 | `apis.api_docs.show_api_doc(...)` 查 `search_contacts`、`create_transaction`、`send_text_message` | 每个接口的参数和返回格式 |
| 3 | 登录 phone 和 venmo，在通讯录里找到 Kristin，再翻出和她的短信 | 短信里说买菜花了 54 美元 |
| 4 | `create_transaction(amount=54, description="Groceries")`、`send_text_message(message="It is done.")` | 转账和短信都发出去了 |
| 5 | `apis.supervisor.complete_task()` | 交卷，本题结束 |

判分时检查的是最后的数据：只允许改动 Venmo 转账和短信这几张表，正好新增一笔转给 Kristin、金额 54、备注 Groceries 的转账，正好新增一条内容是 It is done. 的短信，并且没有删掉任何短信。中间某一步报错不影响判分，例如这道题里 Agent 先用手机号登录 Venmo 被拒，改用邮箱后才登录成功。

这类任务的标准解法平均要调几十次 API，多的上百次，一个 API 一个工具的做法既放不下 457 份工具定义，也要让模型一次次地调，所以 Agent 写 Python 代码调用这些 API，翻页、筛选和批量操作都写成循环一次执行完。

## 做了什么

- **代码 Agent**：照搬 AppWorld 官方实验里的 ReAct Code Agent，提示词是官方 `react_code_agent/instructions.txt` 的原文，里面先说明怎么用 `apis.api_docs` 查应用和 API，再给一整道示范题的完整对话，最后是通用、应用、代码和交卷四类注意事项和真正的题目；模型每一步回一段话和一个 `python` 代码块，只执行第一个代码块，代码在环境服务的 IPython 里执行，变量在多次执行之间保留，输出原样包成 `Output:` 消息回给模型，不截断也不折叠，在代码里调用 `apis.supervisor.complete_task()` 交卷后这一轮立刻结束，最多 50 步，temperature 为 0、seed 为 100，和官方配置一样。循环跑在 pi 的 Agent 上，执行代码、交卷判断和步数上限都在它的 `shouldStopAfterTurn` 钩子里完成。
- **沙盒**：环境服务跑在自己构建的镜像里，以非 root 用户运行，根文件系统只读，只挂载只读的题目数据，只接入出不了网的内部网络，CPU、内存和进程数都有上限，一个容器同一时间只跑一道题，评测并发靠多副本，agent 服务用 Docker 的 DNS 把服务名展开成每个副本的地址后按借出和归还的方式调度。
- **改动查询**：镜像在官方环境服务之外只加了一个只读接口 `/oa/changes`，用官方判分时同一套比较方法列出这道题开始以来每张表新增、修改和删除了哪些行，不改库，也不影响判分。
- **判分链路校验**：在调模型之前，先把官方给的标准解法当作 Agent 的代码放进同一个沙盒、走同一套判分流程跑一遍，用来确认沙盒、客户端和判分是对的，训练集和验证集的 147 道题全部通过。
- **网页**：对话界面左上角选一个人，默认在这个人的世界里自由提问，这种运行不判分；也可以从这个人的题里选一道，直接发送就是跑这道题并判分。同一段对话可以接着问，下一轮带着上一轮的完整上下文，数据也停在上一轮结束时的状态。执行过程默认收成一行，展开后是每段代码和输出；右侧面板可以看这道题放进去的数据、这一轮改了哪些数据，以及判分结论和没通过的测试差在哪里；完整上下文里是模型那一次实际收到的全部内容。

## 题目考什么

所有题共用同一个底库，里面是 106 个人在九个应用里的数据，合计约 75 万行。每道题只在底库上加一小份 SQL 补丁：先指定用户是谁，再按需要放进这道题的场景数据，例如几条短信、几封邮件或一笔待处理的收款请求，补丁的中位数是 43 行。题号的形式是"场景_变体"，同一个场景有三个措辞和数据不同的变体。

| 划分 | 题数 | 问答题 | 难度 1 / 2 / 3 | 涉及的应用 |
|---|---|---|---|---|
| 训练集 | 90 | 21 | 36 / 36 / 18 | spotify、venmo、phone、file_system、simple_note |
| 验证集 | 57 | 18 | 30 / 24 / 3 | 同上 |
| 普通测试集 | 168 | 33 | 57 / 48 / 63 | 上面五个，另有少量 gmail、splitwise、todoist |
| 高难度测试集 | 417 | 48 | 72 / 150 / 195 | 大部分涉及训练集里没有的 gmail 和 amazon |

问答题要交一个答案，例如"我在 Spotify 上关注的歌手里谁的粉丝最多"；操作题要把数据改对，例如"在 Venmo 上把好友重置成和手机通讯录里的朋友一致，该加的加，该删的删"。每道题有 2 到 24 条单元测试，中位数是 6 条，全部只看最终状态，大致分成四类：

| 类别 | 检查什么 | 例子 |
|---|---|---|
| 答案 | 交的答案和标准答案一致，操作题要求不交答案 | 答案应为 Eliana Harper |
| 改动范围 | 只有题目该改的表变了 | 只允许 venmo.Transaction、phone.GlobalTextMessage、phone.UserTextMessage 有变化 |
| 数量 | 每张表新增、修改、删除的行数正好 | 正好新增 1 笔转账，没有修改和删除 |
| 内容 | 新增或修改的行的字段对 | 收款人是 Kristin，金额是 54，备注是 Groceries |

所有测试都通过才算这道题做对，指标沿用论文里的 TGC（做对的题占比）和 SGC（三个变体全部做对的场景占比）。

## 架构

```mermaid
flowchart LR
  web[web · Next.js] -- HTTP + SSE --> api
  subgraph agent[agent · Node]
    api --> run[评测 / 单题运行]
    run --> harness[harness · 代码 agent 循环]
    harness -- execute --> episode[sandbox · 一道题]
    episode --> pool[环境服务池]
  end
  pool -- HTTP --> aw[(AppWorld 环境服务 × N)]
  api --> pg[(Postgres)] & redis[(Redis)]
  harness -. OTel .-> lf[Langfuse]
```

harness 和沙盒之间只通过 `callTool(name, args)` 交互，所以 harness 不需要知道代码在哪里执行。每道题从池里借一个环境服务，载入这道题的数据库后让 Agent 跑一轮，跑完调用环境服务的判分接口，再关闭这道题并把服务还回池里。模型输出、每次代码执行和判分结果都通过 SSE 实时推给前端。每层的取舍见 [docs/architecture.md](docs/architecture.md)，后续计划见 [docs/appworld-plan.md](docs/appworld-plan.md)。

## 技术栈

| 部分 | 用的 |
|---|---|
| agent | TypeScript、Node 24、[pi](https://github.com/earendil-works/pi)（`pi-agent-core` / `pi-ai`）、Fastify |
| 模型 | 任意 OpenAI 兼容接口（DeepSeek、GPT、Claude、Qwen …） |
| 前端 | Next.js 15、React 19 |
| 存储 | Postgres（运行记录和批次报告）、Redis（缓存） |
| 可观测 | OpenTelemetry → Langfuse |
| 沙盒 | AppWorld 环境服务，自建镜像，多副本 |

## 可观测

在 `.env` 里设置 `COMPOSE_PROFILES=obs` 会同时启动 Langfuse（http://localhost:3100），每道题都会记成一条 trace，每次模型调用、每次代码执行、token 和耗时都可以逐层展开查看，判分结果也会作为分数挂在 trace 上。

![Langfuse](docs/images/langfuse.webp)

## 快速开始

```bash
cp .env.example .env                 # 填一个模型的 key
make appworld-data                   # 安装 AppWorld 并下载数据到 data/external/appworld（需要 uv）
docker compose up -d --build         # http://localhost:3000
```

`make dev` 以开发模式启动并挂载源码热重载，`make down` 停止所有服务。在宿主机上调试时可以用 `make appworld-local` 在本机起四个环境服务，再用 `make groundtruth` 不调模型地跑一遍标准解法，确认整条链路是通的。

## 评测

```bash
docker compose exec agent node dist/cli/eval.js --split dev --sample 15    # 不给 --sample 跑整个划分
```

抽样时同一个场景的三个变体会一起进或一起出，同样的数量每次抽到的是同一批题。网页上的评测页也可以发起一批评测，查看按难度汇总的 TGC 和 SGC，对比两个批次，并点进每道题回放执行过程。

## 代码

```
agent/src/
  agents/      官方 ReAct 提示词的渲染、切分和代码块提取
  harness/     agent 循环（loop）、消息转换（messages）、模型调用和重试（model）、上下文管理（context）、单题运行和批量评测
  sandbox/     AppWorld 客户端、环境服务池、题库、一道题的 episode
  store/       Postgres / Redis
  obs/         OpenTelemetry trace
  api/         HTTP 接口
  cli/         评测和标准解法校验命令
agent/prompts/appworld/ 官方提示词原文、应用说明和 Apache-2.0 许可
appworld/      环境服务镜像和改动查询接口
web/src/components/
  chat/        对话页：回复、执行过程、输入框、选题、完整上下文
  panel/       右侧面板：题目、数据、改动、结果
  eval/        评测页
  ui/          侧栏、抽屉、图标等通用组件
docs/          架构和计划
```

## 许可

代码使用 Apache-2.0 许可。AppWorld 的数据要求公开再分发时必须加密，仓库里不包含数据，需要用 `make appworld-data` 下载到 `data/external/appworld`，这个目录已经加进 .gitignore。
