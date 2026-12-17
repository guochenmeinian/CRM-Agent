# appworld-lab

appworld-lab 是在 [AppWorld](https://github.com/StonyBrookNLP/appworld) 上逐层搭建的代码 agent harness，从官方 ReAct 基线出发，依次加上对话与评测解耦的交卷方式、规划与按依赖并行的只读子 agent（通过结果表只共享事实、不传推理），每一层都在同一套题上和上一层对比，看它多通过了几道题、多花了多少 token 和时间。

**场景**：AppWorld 为每道题准备一个用户和他在邮件、待办、备忘录、文件、通讯录短信、音乐、购物、分账、转账九个应用里的数据，agent 在一个有状态的 Python 沙盒里调用这些应用的 457 个 API 完成用户一句话交代的事，题目自带的单元测试只检查最终的数据和答案。

**任务**：用户会说"Like all the venmo transactions of the ongoing year to and from my roommates."，agent 要先在 phone 通讯录里按关系找出室友，再翻完今年的 Venmo 交易逐条点赞，单元测试检查是否正好点赞了这些交易而没有改动别的数据。之前官方 ReAct 基线在 15 道验证题上失败的 8 道全是题目理解和数据来源的错（比如去 Venmo 里按名字搜室友），没有一道是代码写错，所以要加的是把题读对、对着题核对、把做错的记下来的结构，而不是更会写代码。

**做法**：三个执行 agent 变体共用一个循环、一个沙盒和一套判分：`official` 是官方 ReAct 原样；`react` 改成回复 `<output>/<message>` 结束并由评测适配器按 `complete_task` 的写法代交，让评测和自由多轮对话共用同一套执行逻辑；`plan` 由规划 agent 先写任务说明（明确数据来源、易错歧义和是否需要答案），再把只读查询按依赖分给几个子 agent 并行做，子 agent 之间通过结果表只传查到的事实而不传推理，最后由单个子 agent 串行完成全部写操作和答复。设计见 [docs/harness-design.md](docs/harness-design.md)，系统架构见 [docs/architecture.md](docs/architecture.md)，题集见 [docs/task-sets.md](docs/task-sets.md)。

**结果**：训练集和验证集的 147 道官方标准解法经评测适配器代交后全部通过，证明代交不改变判分；三套固定分层题集已按场景成组选定（learn 30、holdout 15、test 60，互不重叠）；在 holdout 上用 `gpt-5.4-mini` 各跑两轮（共 30 次），`plan` 相比 `react` 通过题数从 **7/30 提升到 15/30**，单元测试通过率从 **69%（137/198）提升到 81%（160/198）**，详见 [docs/harness-design.md](docs/harness-design.md)。

![对话](docs/images/chat.png)

## 开始

```bash
cp .env.example .env            # 填一个模型的 LLM_API_KEY、LLM_BASE_URL 和 LLM_MODEL
make appworld-data              # 用 uv 安装 AppWorld 并把数据下载到 data/external/appworld
docker compose up -d --build    # 网页 http://localhost:3000，Langfuse http://localhost:3100
```

Langfuse 随服务一起启动，账号是 `admin@appworld-lab.local`，密码是 `appworld-lab-local`，网页右侧面板的链接会打开当前对话的 session 或当前运行的 trace。代码使用 Apache-2.0 许可，AppWorld 的数据不进仓库。

## 评测

指标是 TGC（单元测试全过的题的比例）和 SGC（三个变体全过的场景的比例），题集按场景成组，见 [docs/task-sets.md](docs/task-sets.md)。

```bash
make sets                                   # 打印三套题集，不跑题
make eval SET=holdout                       # 默认 react
make eval SET=holdout A=plan                # 同一套题跑规划 + 并行查询变体
make eval SET=holdout A=official            # 官方 ReAct 基线
make eval SPLIT=dev N=15                    # 也可以按划分抽样
```

`make groundtruth` 不调模型，用标准解法复现整条判分链路。网页的评测页可以单题运行，也可以批量运行并逐题对比两个批次。

## 实现

所有 agent 共用 `harness/loop.ts` 的同一个循环：pi Agent 每回复一步就交给这个 agent 的 `act` 函数，`act` 决定执行代码后接着跑还是结束，一个 agent 的全部差异都在它的提示词和 `act` 里。

| 实现 | 提示词 | 每一步 | 结束 |
|---|---|---|---|
| `official` | AppWorld 的 ReAct Code Agent 原文 | 执行回复里的第一个代码块，输出包成 `Output:` 回给模型 | 代码里调用 `complete_task` |
| `react` | 由官方提示词改出，只改结束方式 | 同上 | 回复 `<output>` 和 `<message>`，评测时由评测适配器交卷 |
| `plan` | `planner.txt` 输出 JSON 说明，子任务各自用 `react` | 只读子任务按 `needs` 并行查并写入结果表，最后子任务串行修改 | 最后子任务回复 `<output>` 和 `<message>`，经评测适配器交卷 |
| 调度 Agent | 用户是谁、现在几点、有哪些应用，要求用 `<task>` 派活 | 每个 `<task>` 交给选定的执行 Agent，结果以 `<result>` 回给它 | 不含 `<task>` 的回复就是给用户的话 |

执行 Agent 每个任务从一个新上下文开始，调度 Agent 的上下文只有对话和任务结果，多轮对话因此不会越聊越长。对话借用这个人的一道题的世界，第一次派任务时才借环境，下一轮在新环境里先重放上一轮执行过的代码，开始每个任务前用 `/oa/task` 把当前任务换成这个任务。环境服务是自建镜像，以非 root 用户、只读文件系统、断网和资源上限运行，一个容器同时只跑一道题，镜像在官方接口外加了 `/oa/changes`、`/oa/task` 和 `/oa/submit`。

## 代码架构

```mermaid
flowchart LR
  web[web · Next.js] -- HTTP + SSE --> api
  subgraph agent[agent · Node]
    api --> run[run]
    run -- 对话 --> orch[调度 Agent]
    orch -- task --> data[执行 Agent]
    run -- 评测 --> data
    data -- execute --> episode[episode]
    run -- 评测适配器 --> episode
    episode --> pool[环境服务池]
  end
  pool --> aw[(AppWorld 环境服务 × N)]
  api --> pg[(Postgres)]
  run -. OTel .-> lf[Langfuse]
```

```
agent/src/
  harness/
    loop.ts             模型每回一步交给 agent 的 act 决定下一步
    agents/             index.ts 是变体登记表，shared.ts 是官方模板渲染和取代码块
      official/         AppWorld ReAct
      react/            执行 Agent，finish.ts 解析 <output>/<message>
      plan/             规划说明解析（spec.ts）、按依赖并行的只读子 Agent 与结果表汇总
      orchestrator/     调度 Agent
    run.ts · batch.ts   单次运行和批量评测
  sandbox/appworld/     环境服务客户端、服务池、题库、题集（sets.ts）、数据改动比对（changes.ts）和一道题的 episode
  store/ · obs/ · api/ · cli/
agent/prompts/          react.txt、planner.txt 与 AppWorld 官方提示词原文
appworld/               环境服务镜像和 /oa/* 接口
web/src/components/     chat 是对话页和单题评测，eval 是批量评测，panel 是右侧面板
docs/                   harness 设计、题集、架构说明和 457 个 API 的中文一览
```

## 请求和数据结构

```
POST /api/v1/runs/stream  {task_id, instruction?, parent?, agent?, model?}            api/server.ts
└── runTask(deps, task, model, opts)                                                 harness/run.ts，一次运行是一条 trace
    ├── ep = new AppWorldEpisode(task, pool)                                         sandbox/appworld/episode.ts
    ├── 对话：deps.runner({systemPrompt: orchestratorPrompt(brief), history: parent.context, act: orchestratorAct(run)})
    │   └── orchestratorAct(reply)：tasksOf(reply) 里的每个 <task>
    │       ├── env()：ep.setup() → pool.acquire() → /initialize，ep.replay(parent 的代码) → /execute
    │       ├── ep.retask(instruction) → /oa/task
    │       ├── runData(instruction)：deps.runner({messages: reactMessages(brief, instruction), act: reactAct(o)})
    │       │   └── reactAct(reply, {call})
    │       │       ├── 有代码块：call("execute", {code}) → ep.callTool() → /execute → Output:
    │       │       └── 没有代码块：parseFinal() → <output><message> → done
    │       └── resultMessage(outcomes) → <result> 回到调度 Agent
    ├── 评测 official：deps.runner({messages: officialMessages(), act: officialAct()}) → complete_task
    ├── 评测 react：runData(题面) → ep.submit(answerValue(output)) → /oa/submit
    ├── 评测 plan：runPlan(题面) → planner → 并行 read 子 agent → 结果表 → final 子 agent → ep.submit()
    ├── ep.evaluate() → /evaluate，ep.readChanges() → /oa/changes
    └── ep.teardown() → /close → pool.release()，store.save(record)

deps.runner = piRunner(registry)                                                     harness/loop.ts
└── pi Agent 每回一步：shouldStopAfterTurn → act(reply, {step, call}) → {next} 接着跑 | {done} 结束
SSE：status · step_start · text · step_end · tool_start · tool_end · verify · result
```

```
RunRecord
├── run_id · thread · parent · task_id · agent · executor · model · trace_id
├── instruction · answer · message · free · passed · completed
├── tasks[]         instruction · output · message · steps · error
├── calls[]         turn · args.code · ok · ms · result
├── transcript[]    role · agent · task · text
├── checks[]        name · passed · detail
├── changes[]       model · added[] · updated[]{id, fields, before, after} · removed[]
├── plans[]         instruction · spec · board[]
├── context · replay
└── steps · tokens · cost · ms
```

```
/api/v1
├── models · obs · env/status · people/:email · db/table
├── tasks · tasks/:id · tasks/:id/seed
├── runs/stream · runs · runs/:id
├── threads/:id · threads/delete
└── batches

AppWorld 环境服务
├── /initialize · /execute · /evaluate · /close
└── /oa/changes · /oa/task · /oa/submit
```

## AppWorld API

九个应用加 supervisor 和 api_docs 一共 457 个 API，按应用和动词分类的中文一览见 [docs/appworld-apis.md](docs/appworld-apis.md)。
