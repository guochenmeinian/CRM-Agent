# oa-pi

这是一个基于 [pi](https://github.com/earendil-works/pi) 二次开发的个人助手，它替用户在九个日常应用（邮件、待办、备忘录、文件、通讯录短信、音乐、购物、分账、转账）里办事：调度 Agent 和用户多轮对话，把要做的事拆成任务交给执行 Agent，执行 Agent 在一个有状态的 Python 沙盒里写代码调用这些应用的 API。沙盒和题目来自 [AppWorld](https://github.com/StonyBrookNLP/appworld)，每道题跑完以后用题目自带的单元测试检查最终的数据和答案来判分。

![对话](docs/images/chat.png)

## 场景

一位用户把自己所有应用的账号交给助手，用一句话交代一件事，例如"Kristin 前几天替我付了买菜的钱，按我们短信里说的金额在 Venmo 上还给她，备注 Groceries，再发短信告诉她 It is done."，助手会按下面的步骤完成：

| 步 | Agent 写的代码 | 看到的输出 |
|---|---|---|
| 1 | `apis.supervisor.show_profile()`、`show_account_passwords()` | 用户是谁，以及每个应用的密码 |
| 2 | `apis.api_docs.show_api_doc(...)` 查 `search_contacts`、`create_transaction`、`send_text_message` | 每个接口的参数和返回格式 |
| 3 | 登录 phone 和 venmo，在通讯录里找到 Kristin，再翻出和她的短信 | 短信里说买菜花了 54 美元 |
| 4 | `create_transaction(amount=54, description="Groceries")`、`send_text_message(message="It is done.")` | 转账和短信都发出去了 |
| 5 | 不写代码，回复 `<output></output><message>已还钱并发了短信</message>` | 本题结束，由评测适配器代为交卷 |

判分时检查的是最后的数据：只允许改动 Venmo 转账和短信这几张表，正好新增一笔转给 Kristin、金额 54、备注 Groceries 的转账，正好新增一条内容是 It is done. 的短信，并且没有删掉任何短信。中间某一步报错不影响判分，例如这道题里 Agent 先用手机号登录 Venmo 被拒，改用邮箱后才登录成功。

这类任务的标准解法平均要调几十次 API，多的上百次，一个 API 一个工具的做法既放不下 457 份工具定义，也要让模型一次次地调，所以 Agent 写 Python 代码调用这些 API，翻页、筛选和批量操作都写成循环一次执行完。

## 做了什么

- **执行 Agent**：写代码办一件事的 agent，以 AppWorld 官方实验里的 ReAct Code Agent 为底，提示词由官方 `react_code_agent/instructions.txt` 改出来，先说明怎么用 `apis.api_docs` 查应用和 API，再给一整道示范题的完整对话，最后是通用、应用、代码和结束四类注意事项和真正的题目；模型每一步回一段话和一个 `python` 代码块，只执行第一个代码块，代码在环境服务的 IPython 里执行，变量在多次执行之间保留，输出原样包成 `Output:` 消息回给模型，最多 50 步，temperature 为 0、seed 为 100。和官方唯一的区别是怎么结束：它不调用 `apis.supervisor.complete_task()`，而是在一条不带代码的回复里给出 `<output>` 和 `<message>`，前者是给评测的答案，不需要答案就空着，后者是给人看的一句话；第一次给出答复时先反思一次，把题目和这件事开始以来改过的数据摆给它看，确认无误后再答一遍，否则接着写代码改。
- **评测适配器**：执行 Agent 不知道 AppWorld 的"当前任务"和交卷约定，评测时由我们把它的 `<output>` 写进 supervisor 库里当前任务那一行，写法和官方 `complete_task` 一字不差，再调用官方判分；官方判分只从这一行读答案，所以分数和模型自己交卷一样。镜像为此加了 `/oa/submit`。照搬的官方 ReAct 也保留着，用 `--agent official` 跑，作为同一批题上的基线。
- **调度 Agent**：对话页里和用户说话的 agent，自己不碰应用，需要查或改数据时把事情写成一个或几个 `<task>`，按顺序交给执行 Agent，每个任务一个干净的上下文，拿回每个任务的 `<output>` 和 `<message>` 后再回复用户；打招呼、问前文这类话直接回复。它的上下文只有和用户的对话和任务结果，不含执行 Agent 写的代码，所以多轮对话不会越聊越长；任务要写得自成一体，名字、id、金额都写进去，因为执行 Agent 看不到对话。评测不经过它，题面本身就是一个完整的任务，直接交给执行 Agent。
- **沙盒**：环境服务跑在自己构建的镜像里，以非 root 用户运行，根文件系统只读，只挂载只读的题目数据，只接入出不了网的内部网络，CPU、内存和进程数都有上限，一个容器同一时间只跑一道题，评测并发靠多副本，agent 服务用 Docker 的 DNS 把服务名展开成每个副本的地址后按借出和归还的方式调度。
- **改动查询**：镜像在官方环境服务之外加了一个只读接口 `/oa/changes`，用官方判分时同一套比较方法列出这道题开始以来每张表新增、修改和删除了哪些行，不改库，也不影响判分。
- **对话**：自由提问借用一道题的世界，镜像另加了 `/oa/task`，执行 Agent 开始每个任务前把 supervisor 库里当前任务那一行换成这个任务，所以就算模型查 `show_active_task` 也只会看到自己正在做的事，不会看到借来的那道原题。
- **判分链路校验**：在调模型之前，先把官方给的标准解法当作 Agent 的代码放进同一个沙盒、走同一套判分流程跑一遍，用来确认沙盒、客户端和判分是对的，训练集和验证集的 147 道题全部通过；再把标准解法里的 `complete_task` 换成只记下答案，答案按模型会写在 `<output>` 里的样子转成文字后经评测适配器代交，147 道同样全部通过，说明不调 `complete_task`、由我们代交不影响判分。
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
    run --> orch[调度 Agent · 对话]
    orch -- task --> data[执行 Agent · 写代码]
    run -- 评测 --> data
    data -- execute --> episode[sandbox · 一道题]
    run -- 评测适配器 --> episode
    episode --> pool[环境服务池]
  end
  pool -- HTTP --> aw[(AppWorld 环境服务 × N)]
  api --> pg[(Postgres)] & redis[(Redis)]
  data -. OTel .-> lf[Langfuse]
```

Agent 和沙盒之间只通过 `callTool(name, args)` 交互，所以 Agent 不需要知道代码在哪里执行，也不需要知道 AppWorld 怎么交卷。评测时每道题从池里借一个环境服务，载入这道题的数据库后让执行 Agent 做题，它最后给出的答案由评测适配器写进去，再调用官方判分接口，然后关闭这道题并把服务还回池里；对话时由调度 Agent 回复用户，不判分。模型输出、每次代码执行和判分结果都通过 SSE 实时推给前端。每层的取舍见 [docs/architecture.md](docs/architecture.md)，后续计划见 [docs/appworld-plan.md](docs/appworld-plan.md)。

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

`.env.example` 里默认 `COMPOSE_PROFILES=obs`，所以 `docker compose up` 会同时启动 Langfuse（http://localhost:3100，默认账号 `admin@oa-pi.local`，密码 `oa-pi-local`，项目 `oa-pi`），不用另外配 key。每次运行记成一条 trace，每次模型调用、每次代码执行、token 和耗时都可以逐层展开查看，判分结果也会作为分数挂在 trace 上；一段对话是一个 session。网页右侧面板顶上的 Langfuse 链接直接打开当前这段对话或这次运行。不想要可观测就把 `COMPOSE_PROFILES` 留空，少起 5 个容器。

![Langfuse](docs/images/langfuse.webp)

## 快速开始

```bash
cp .env.example .env                 # 填一个模型：LLM_API_KEY / LLM_BASE_URL / LLM_MODEL，或 DEEPSEEK_API_KEY
make appworld-data                   # 安装 AppWorld 并下载数据到 data/external/appworld（需要 uv 和 Python 3.11）
docker compose up -d --build         # 对话和评测 http://localhost:3000，Langfuse http://localhost:3100
```

`make dev` 以开发模式启动并挂载源码热重载，`make down` 停止所有服务。在宿主机上调试时可以用 `make appworld-local` 在本机起四个环境服务，再用 `make groundtruth` 不调模型地跑一遍标准解法，确认整条链路是通的。

## 评测

```bash
docker compose exec agent node dist/cli/eval.js --split dev --sample 15                     # 默认 react+reflect；不给 --sample 跑整个划分
docker compose exec agent node dist/cli/eval.js --split dev --sample 15 --agent official    # 换一个变体，同一批题上对比
```

执行 Agent 有几个变体，在 `agent/src/harness/agents/index.ts` 里登记，每个变体比上一个多一项能力，同一批题上逐个跑就是消融：

| 变体 | 内容 |
|---|---|
| `official` | AppWorld 官方 ReAct Code Agent 原样，官方提示词，在代码里调 `complete_task` 交卷 |
| `react` | 提示词只改结束方式，回复 `<output>`/`<message>`，经评测适配器交卷 |
| `react+reflect` | 在 `react` 上加一次反思，答复前对照题目和这件事改过的数据检查一遍（默认） |

抽样时同一个场景的三个变体会一起进或一起出，同样的数量每次抽到的是同一批题。网页评测页的"批量"里也可以选模型和变体发起一批评测，查看按难度汇总的 TGC（单元测试全过的题占多少）和 SGC（一个场景的几道变体题都过的场景占多少），对比两个批次，并点进每道题回放执行过程。

## 代码

```
agent/src/
  harness/
    loop.ts        通用循环：模型每回一步交给 agent 的 act 决定接下来做什么
    agents/        index.ts 变体登记表；shared.ts 官方的模板渲染和取代码块
      official/    官方 ReAct 原样（基线）
      react/       执行 agent：结束方式（finish）、反思（reflect）
      orchestrator/ 调度 agent：对话、派发任务
    run.ts / batch.ts  单题运行（评测和对话）、批量评测；messages / model 是消息转换和模型调用
  sandbox/     AppWorld 客户端、环境服务池、题库、一道题的 episode
  store/       Postgres / Redis
  obs/         OpenTelemetry trace
  api/         HTTP 接口
  cli/         评测和标准解法校验命令
agent/prompts/  react.txt 是执行 agent 的提示词；appworld/ 下是官方提示词原文、应用说明和 Apache-2.0 许可
appworld/      环境服务镜像，以及改动查询、对话换任务、评测代交三个接口
web/src/components/
  chat/        对话页（/）和评测页单题（/eval）共用的界面：回复、执行过程、输入框、题目一览、完整上下文
  panel/       右侧面板：题目、数据、改动、结果
  eval/        评测页的批量评测（/eval/batch）
  ui/          侧栏、抽屉、图标等通用组件
docs/          架构、计划和 457 个 API 的中文一览（appworld-apis.md）
```

## 许可

代码使用 Apache-2.0 许可。AppWorld 的数据要求公开再分发时必须加密，仓库里不包含数据，需要用 `make appworld-data` 下载到 `data/external/appworld`，这个目录已经加进 .gitignore。
