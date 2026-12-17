# 架构设计

这份文档说明 agent 服务每一层做了什么、为什么这么做，以及还没解决的问题。执行 agent 各层变体的设计见 [harness-design.md](harness-design.md)，题集见 [task-sets.md](task-sets.md)。

## 1. 要解决的问题

AppWorld 的一道题是用户的一句话，例如"把我 Spotify 歌单里所有我点过喜欢的歌都下载下来"，Agent 要在九个应用里查数据、做判断、改数据，最后交卷。判分程序对比开始和结束时的数据库，既检查该改的记录改对了，也检查没有误改别的数据。这类任务有三个特点决定了 harness 的形状：

| 特点 | 例子 | 对 harness 的要求 |
|---|---|---|
| API 调用多 | 标准解法平均要调几十次 API，翻页、按条件筛选、逐条操作 | 用代码批量调用，而不是一个 API 一次工具调用 |
| 列表要翻页 | `show_liked_songs` 一次只返回一页，不翻到空页就会漏数据 | 提示词明确要求翻页拿全 |
| 不能多改 | 多发一条收款请求、多删一首歌都会让"没有误改"的测试失败 | 交卷之前要能检查改动范围（见计划里的复核和回滚） |

所有题共用同一套基础数据库（106 个人在九个应用里的数据），每道题只在上面加一小份差异，这让同一个 harness 在几百道题上反复迭代成为可能。

## 2. 总体结构

```mermaid
flowchart TB
  subgraph agent[agent 服务 · Node]
    api[HTTP API / 评测命令] --> run[runTask：一道题]
    run --> loop[piRunner：agent 循环]
    loop -- callTool --> ep[AppWorldEpisode]
    ep --> pool[EnvPool：借出 / 归还]
  end
  pool -- POST /initialize /execute /evaluate /close --> aw1[(环境服务 1)]
  pool --> aw2[(环境服务 2)]
  pool --> awn[(环境服务 N)]
```

一道题的流程是：从池里借一个环境服务，`/initialize` 载入题目（基础库加差异，时间冻结在题目给定的时刻），把题面、主管信息和当前时间交给 Agent，Agent 每次调用 `execute` 就是一次 `/execute`，每次执行后查一下 `/task_completed`，交卷了就结束这一轮，然后 `/evaluate` 跑单元测试，最后 `/close` 并把服务还回池里。出错的情况（模型报错、超时、服务连不上）都记进运行记录的 `error`，不会让整批评测停下，服务也一定会还回池里。

## 3. 分层和每层的取舍

### 3.1 Agent：官方基线、执行变体与对话调度

所有 agent 都跑在 `harness/loop.ts` 的同一个循环上：pi 的一个不带工具定义的纯文本 Agent，加上 `shouldStopAfterTurn` 钩子。模型每回一步，钩子把回复交给当前 agent 的 `act` 函数，决定执行代码后把输出通过 `steer` 塞回下一轮，还是结束循环。各 agent 的全部差异只在提示词和 `act`。

**official**（`harness/agents/official/`）是 AppWorld 官方实验里的 ReAct Code Agent（`experiments/code/simplified/react_code_agent.py`，配置取自 `experiments/configs/simplified_react_code_agent`），照原样搬过来，评测时用 `--agent official` 作为基线：

1. 模型回一段话，里面一个 ```` ```python ```` 代码块；
2. 只取第一个完整的代码块执行，回复截到这个代码块为止，后面多写的内容丢掉；最后一个代码块没闭合时，取它并补上结尾的三个反引号；没有代码块时照样执行一段空代码；
3. 执行输出原样包成 ```` Output:\n```\n...``` ```` 作为下一条用户消息，接着调模型。

交卷是 Agent 在代码里调用 `apis.supervisor.complete_task(answer=...)`，每次执行之后查一下 `/task_completed`，交了就结束，否则到 50 步停。采样用 temperature 0、seed 100，环境服务用官方默认的 `random_seed=100` 和 `raise_on_extra_parameters=True`。

**执行 Agent `react`**（`harness/agents/react/`）是评测和对话默认用的。写代码的部分和官方一样，区别在结束方式：回复里有代码块就执行，没有代码块就是最后的答复，格式是 `<output>答案</output><message>给人看的一句话</message>`，不需要答案的任务 `<output>` 空着，做不到的事在 `<message>` 里说明，不拿别的操作顶替。它完全不知道 AppWorld 的"当前任务"和 `complete_task`，这些由评测适配器处理（3.5）。

**执行 Agent `plan`**（`harness/agents/plan/`）在 `react` 之上加了规划与并行只读查询：规划 agent 先输出 JSON 任务说明（目标、数据源、歧义、是否需要答案和子任务列表），最多 3 个只读子任务各自用干净上下文按 `needs` 依赖并行查询（沙盒 `/execute` 排队互斥执行），查到的结果汇成结果表交给最后一个子 agent 串行完成写操作和 `<output>/<message>` 答复；规划两次不合格则自动退回单个 `react`。详见 [harness-design.md](harness-design.md)。

**调度 Agent**（`harness/agents/orchestrator/`）只在对话里用，有 system prompt，说明它替谁办事、现在几点、执行 Agent 能操作哪些应用。用户的话需要查或改数据时，它的回复只写一个或几个 `<task>`，钩子按顺序把每个任务交给执行 Agent，每个任务一个新的上下文，但在同一个世界里，前面任务改过的数据和定义的变量都还在；做完把每个任务的 `<output>` 和 `<message>` 包成 `<result>` 作为下一条消息，它再据此回复用户或者继续发任务。不需要应用时直接回复。对话里环境只在第一次发任务时才借、载入和重放，打招呼、问前文这类话不碰环境，省下借环境和重放之前几轮代码的时间。执行 Agent 看不到对话，所以任务要写得自成一体，例如用户问"Tammy 那三笔的备注分别是什么"，它发出的任务是 "Find the three Venmo payments to Tammy Weaver from the last 7 days and tell me the note attached to each of the three amounts: $10.00, $95.00, and $147.00."。一次运行里调度和执行的步号共用一套计数，执行 Agent 的步骤嵌在调度发任务的那一步里，前端和 trace 都按这个顺序展示。

### 3.2 提示词

官方 ReAct 的提示词在 `agent/prompts/appworld/react_code_agent.txt`，是官方 `experiments/prompts/react_code_agent/instructions.txt` 的原文（StonyBrookNLP/appworld 42b5bcf，Apache-2.0）。官方用 Jinja 渲染后按 `USER:` 和 `ASSISTANT:` 切成 23 条消息：

| 部分 | 内容 |
|---|---|
| 开头 | "I am your supervisor…"，说明要在 Python REPL 里多步写代码，以及 `show_app_descriptions`、`show_api_descriptions`、`show_api_doc` 三个查文档的 API，再给出主管的姓名、邮箱和电话 |
| 示范 | 一整道 "How many playlists do I have in my Spotify playlist library?" 的对话：查 API、查登录文档、从 supervisor 拿密码、登录、翻页拿全部歌单、交卷 |
| 注意事项 | 通用（自己做决定、不要编造值、不要误伤其他数据）、应用（个人信息在 supervisor，"朋友"指通讯录，时间要用 API 取，翻页要拿全）、代码（一步一小段、先查文档再调用）、交卷（答案只给值，数字用阿拉伯数字） |
| 题目 | 主管的姓名、邮箱、电话，和 `Task: ...` |

应用说明是官方 `task.app_descriptions` 按 `json.dumps(indent=1)` 生成的原文，所有题目都一样，存在 `app_descriptions.json`。主管信息在第一条消息里，所以换题以后前缀缓存不会命中，这一点和官方一致。

执行 Agent 的提示词 `agent/prompts/react.txt` 由上面的原文改出来，只改两处，其余一字不差：

| 位置 | 官方 | 执行 Agent |
|---|---|---|
| 示范题最后一步 | 调 `apis.supervisor.complete_task(answer=num_playlists)`，再收到 "Marked the active task complete." | 不写代码，回复 `<output>23</output><message>You have 23 playlists in your Spotify library.</message>`，所以少一条消息，共 22 条 |
| 注意事项 D | 必须调 `complete_task`，做不到可以 `status="fail"` | 做完回复不带代码块的 `<output>`/`<message>`；不需要答案就空着；做不到就在 message 里说明，不拿别的操作顶替；答案只给值、数字用阿拉伯数字的要求照旧 |

### 3.3 上下文

官方配置里 `max_prompt_length` 和 `max_output_length` 都是空的，也就是执行输出不截断、旧步骤不折叠，这里也一样，模型看到的就是每一步的完整输出。存进运行记录时每次输出最多留 12,000 字符，只影响记录，不影响模型。

### 3.4 沙盒

环境服务在一个进程里只有一个全局的 world，所以一个进程同一时间只能跑一道题，并发靠多开进程。部署上用自己从 pip 包构建的镜像（`appworld/Dockerfile`），而不是官方镜像，方便加固：

| 层 | 做法 |
|---|---|
| 用户和文件系统 | 非 root 用户，根文件系统只读，只有实验输出目录和 `/tmp` 是内存盘 |
| 数据 | 题目数据从宿主机只读挂载，不打进镜像，因为数据许可不允许公开分发明文 |
| 网络 | 只接入 `internal` 的沙盒网络，出不了网，agent 服务同时接入沙盒网络和默认网络 |
| 资源 | 每个副本限 1 核、2 GB 内存、256 个进程，去掉全部 capability，禁止提权 |
| 调度 | compose 起 N 个副本，agent 只配一个 `http://appworld:9000`，启动时用 Docker DNS 解析成每个副本的地址，题目按借出和归还的方式分配，都在用时排队 |

镜像启动的是 `appworld/oa_server.py`，它原样使用官方的环境服务，多加了对话用的 `/oa/task`（见 3.7）、评测适配器用的 `/oa/submit`（见 3.5）和一个只读接口 `/oa/changes`，用官方判分时同一套 `changed_model_names` 和 `changed_records` 比较这道题开始时和当前的数据库，返回每张表新增、修改和删除了哪些行，网页上的"改动"就来自这里。环境服务每执行一段代码都会把状态存盘，所以这个接口随时都能调，不改库，也不影响判分。

环境服务本身还有一层 Python 级别的黑名单（例如直接调用 `os.system` 会报"不允许使用"），但官方仓库有人报告过绕过方法，所以把容器当作真正的防线。

### 3.5 判分链路校验和评测适配器

在调模型之前，`npm run groundtruth` 把每道题的官方标准解法当作 Agent 的代码，走同一个 episode 和判分流程执行一遍。训练集和验证集的 147 道题全部通过，说明客户端、服务池和判分的对接是对的。

校验时发现一个细节：标准解法默认依赖 `raise_on_failure=False`，也就是接口报错时不抛异常、继续往下执行。例如题目 3ab5b8b_1 要下载歌单里所有点过喜欢的歌，这 22 首里有 1 首已经下载过，标准解法照样对它调用 `download_song`，接口返回 422"这首歌已经下载过"，在默认设置下这会抛异常中断，后面的歌都没下载，147 道里有 11 道因此失败。官方自己的校验也是用 `raise_on_failure=False` 跑的，所以校验命令沿用这个设置，而 Agent 运行时保持默认的抛异常，让模型直接看到报错。

执行 Agent 不调 `complete_task`，评测时由适配器代交。官方判分的每道题的 `evaluation.py` 都从结束时的 supervisor 库读当前任务那一行，用 `json.loads(Task.answer)` 取答案，和标准答案经 `answer_to_text` 归一化后比较（去引号，"7909.0" 和 7909 视为相同，文字数字转成数字）；`status` 只用来设置 `test.task_completed`，不参与判分。所以镜像加的 `/oa/submit` 照着官方 `complete_task` 的写法写这一行（`answer = json.dumps(answer)`，`status`），`<output>` 里的文字按模型调 `complete_task` 时会传的参数还原：空就是 None，是合法 JSON（数字、带引号的字符串）就按 JSON 取，否则就是那段字符串。没给出答复（到步数上限或出错）就不代交，和官方模型没交卷一样。

适配器用 `npm run groundtruth -- --submit` 校验：把标准解法里的 `complete_task` 换成只记下参数，参数按模型会写在 `<output>` 里的样子转成文字，再走上面这条路代交和判分，并确认标准解法自己没有交卷。147 道题全部通过。

### 3.6 可观测性和评测

一道题是一条 trace，下面是 agent span，再下面是每次模型调用（generation）和每次代码执行（tool），模型输入输出、token、费用、首 token 时间都记在 span 属性上，判分结果作为分数挂在 trace 上。一批评测在 Langfuse 里是一个 session。

运行记录存在 Postgres 里，摘要包括是否通过、是否交卷、通过几条测试、步数、执行出错次数、token 和耗时，完整记录还包括每次执行的代码和输出、模型看到的完整 transcript 和题目之前的提示词。批次报告按总体和难度汇总 TGC、SGC、测试通过率、交卷率、平均步数和执行出错率。

### 3.7 网页

网页有对话和评测两页，评测页又分单题和批量：对话页和单题是同一套对话界面，批量是一批题的评测和对比。左上角选一个人，题库里一共 106 个人，每个人是若干道题的主角。对话页在这个人的默认世界里自由提问：取他的题里场景补丁最少的那道（106 人里有 71 人有一道题完全没放额外数据），用那道题的时间和底库，不判分。

借来的世界里，supervisor 库的 `Task` 表还存着原题，`show_active_task` 读的就是它。执行 Agent 的提示词不提这个接口，但它查 supervisor 的 API 列表时能看到，看了就会去做原题，例如用户说"你都知道啥"，模型会查到原题 "How much money have I sent to or received from others on venmo this month so far?"，算出 1592。所以对话里执行 Agent 开始每个任务前，先调用镜像的 `/oa/task` 把这一行的 instruction 换成这个任务，status 清空，answer 恢复成初始的 `<<NOT_GIVEN>>`；这一行不算用户数据，不列进改动。对话由调度 Agent 回复用户（3.1），不判分；开始前在页头选调度 Agent 把任务交给哪个执行 Agent 变体，对话开始后就定了，跟进沿用第一轮的变体；选官方 ReAct 时它用 `complete_task` 交的答案当任务的 `<output>`。每段对话在 Langfuse 里是一个 session（`chat:<第一轮 run_id>`），评测的每次运行是一条 trace，右侧面板顶上有对应的链接。评测页单题先列出这个人的全部题目，按场景分组，带难度和用到的应用；选一道，输入框里是这道题的原始指令（只读），页头选执行 Agent 的变体、输入框里选模型，发送就是跑这道题并判分，一次运行一轮，不接着聊。对话和判分的运行在两页的侧栏里分开列。

同一段对话可以多轮。每一轮都要占一个环境、重新初始化世界，所以开新一轮时先把之前几轮执行过的代码按顺序在新世界里静默重放一遍，因为 AppWorld 的时间是冻结的、随机种子是固定的，重放出来的数据和 IPython 里的变量与上一轮结束时完全一致；然后把上一轮结束时调度 Agent 的完整消息列表作为这一轮的初始上下文，再接上用户的新消息；执行 Agent 每个任务都从头开始，不带上下文。每一轮单独存一条运行记录，用 `thread`（第一轮的 run_id）和 `parent` 串起来，记录里另存这一轮调度 Agent 的上下文、需要重放的代码，以及这一轮发出的每个任务和它的结果。跟进的轮次一律不判分，改动页显示的是从对话开始到现在的累计改动。右侧面板有四页：题目和用户信息；数据，即这道题在共用底库上额外放进去的行，由 agent 服务解析题目目录下的 SQL 补丁得到；改动，即这一轮跑完后各张表和开始时相比的差异；结果，先给出对或不对的结论，只展开没通过的测试，并把断言信息解析成"实际和应为"、"多了哪些和少了哪些"。执行过程默认收成一行，展开后是每段代码和它的输出，完整上下文抽屉里按先后列出每一条消息，标明是用户、调度、执行、任务结果还是复核，顶上是整段对话的 token 和费用。

## 4. 为什么用 pi，而不是更大的框架

pi 的 Agent 只负责循环本身：调模型、把消息接回上下文，其余的都是钩子。官方 ReAct 不用工具调用，所以这里只用了 `shouldStopAfterTurn`（取代码、执行、判断交卷和步数）和 `steer`（把执行输出作为下一条用户消息），模型调用的重试和采样参数在 `streamFn` 外面包了一层。harness 要迭代的正是这些地方，框架越薄，每一处改动的效果越容易在消融里单独测出来。

## 5. 已知边界与后续方向

| 边界 | 已有底座 / 后续方向 |
|---|---|
| 细粒度漏改或误改要到判分时才暴露 | 镜像 `/oa/changes` 与 `sandbox/appworld/changes.ts` 已能输出表级增删改摘要，可接独立上下文的只读核对 agent 交卷前把关 |
| 每次运行从零摸索，没有跨题经验沉淀 | `sets.ts` 已固定 `learn / holdout / test`（含 3 个仅在 `test` 出现的应用），可用于从失败轨迹提炼手册并检验泛化 |
| 容器还没有用 seccomp 禁掉 `execve`、`fork` 这类系统调用 | 补齐容器 seccomp 配置，并用已知的 Python 沙盒绕过用例写回归测试 |
