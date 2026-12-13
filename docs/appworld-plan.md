# AppWorld 重构方案：代码 agent + 沙盒 + 跨题记忆

## 1. 为什么改成代码 agent

AppWorld 是一个统一的世界：9 个应用（amazon、file_system、gmail、phone、simple_note、splitwise、spotify、todoist、venmo），457 个 API，106 个虚构用户。所有题目共用一套基础库，每道题只在上面叠加一小份差异数据，前面看的那道题合计只有 3.5 KB。题目一共 732 道：训练集 90、验证集 57、普通测试集 168、高难度测试集 417。

一道题要调的 API 次数，函数调用根本装不下：

| 题目 | 难度 | 标准解法调用 API 的次数 |
|---|---|---|
| 82e2fac_1：我歌单里点赞最多的歌叫什么 | 1 | 71 |
| 692c77d_1：给歌单里点过赞的歌全部打 5 星 | 2 | 145 |
| 6104387_1：把三个库的歌去重后导出成 CSV | 3 | 195 |

如果每次 API 调用都是一次函数调用，每个结果都会进上下文，一道简单题就有 71 轮。改成让模型写 Python 代码：在一个有状态的 Python 环境里写循环、翻页、过滤，一段代码就能调完几十次 API，进上下文的只有它打印出来的内容。

## 2. 架构

```mermaid
flowchart LR
  subgraph web[web · Next.js]
    chat[对话 / 回放]
    evalui[评测 /eval]
  end

  subgraph agent[agent · Node / TypeScript]
    api[API · Fastify + SSE]
    runner[运行器<br/>单题 / 批量]
    subgraph harness[harness]
      loop[agent 循环<br/>pi Agent]
      ctx[上下文管理<br/>输出截断 · 旧轮折叠]
      guard[执行前检查<br/>代码静态检查 · 重复写入]
      docs[API 按需查文档<br/>目录 → 完整文档]
      review[复核 agent<br/>只读核对，再交卷]
      mem[经验记忆<br/>检索 · 注入]
    end
    envif[[Environment 接口<br/>setup · tools · call · evaluate · teardown]]
  end

  subgraph sandbox[沙盒池 · Docker]
    w1[appworld 环境容器 1<br/>IPython + 9 个应用 + SQLite]
    w2[appworld 环境容器 2]
    wn[… 容器 N]
  end

  memstore[(经验库<br/>Postgres + 向量索引)]
  pg[(Postgres<br/>运行记录 · 批次)]
  lf[Langfuse]

  web -- HTTP / SSE --> api
  api --> runner --> loop
  loop --> ctx & guard & docs & review & mem
  loop -- execute(code) --> envif
  envif -- HTTP: initialize / execute / evaluate / save_state --> w1 & w2 & wn
  mem <--> memstore
  runner --> pg
  loop -. OTel .-> lf
```

一道题的流程：

```mermaid
sequenceDiagram
  participant R as 运行器
  participant M as 经验记忆
  participant A as 代码 agent
  participant S as 沙盒容器
  participant V as 复核 agent

  R->>S: initialize(task_id)：题面、supervisor、当前时间
  R->>M: 按题面检索相关经验
  M-->>A: 3～5 条经验，放进 system prompt
  loop 每一步
    A->>A: 写一段 Python
    A->>S: execute(code)：执行前先过静态检查和重复写入检查
    S-->>A: 打印输出（超长截断）
  end
  A->>V: 准备交卷
  V->>S: save_state，然后只读查询核对
  alt 发现问题
    V-->>A: 退回，附上具体问题
  else 没问题
    A->>S: apis.supervisor.complete_task(answer)
  end
  R->>S: evaluate → 每条测试是否通过、TGC
  R->>M: 训练集上评测通过的轨迹 → 提炼成经验入库
```

## 3. 代码要怎么改

> 进度：沙盒层、代码 agent、评测、API 和网页已经按下面的结构完成。阶段 0 已完成：训练集和验证集 147 道题的标准解法在我们的沙盒里全部通过判分。3.3 和 3.5 还没有做。

### 3.1 沙盒层

harness 和沙盒之间只通过工具列表和 `callTool` 交互，沙盒这一层是 AppWorld 的实现：

| 文件 | 内容 |
|---|---|
| `sandbox/appworld/client.ts` | 环境服务的 HTTP 接口：initialize、execute、task_completed、evaluate、save_state、load_state、close |
| `sandbox/appworld/pool.ts` | 服务池：服务名展开成每个副本的地址，借出、归还、排队 |
| `sandbox/appworld/tasks.ts` | 读 `data/datasets/*.txt` 和每道题的题面、难度、涉及的应用；按场景抽样 |
| `sandbox/appworld/episode.ts` | 一道题：setup、callTool（执行后查是否交卷）、evaluate、teardown |
| `harness/run.ts`、`harness/batch.ts` | 按数据集划分选题；记录 TGC、SGC、交卷率、按难度汇总 |
| `cli/groundtruth.ts` | 阶段 0：用标准解法跑通判分 |

### 3.2 代码 agent

| 文件 | 内容 |
|---|---|
| `harness/agents/official/` | 官方 ReAct Code Agent：渲染官方模板、按 USER / ASSISTANT 切消息、取第一个代码块、输出包成 `Output:` 消息；评测基线 |
| `harness/agents/react/` | 执行 Agent：同样写代码，结束时回复 `<output>`/`<message>`，`react+reflect` 先反思一次；评测时 `<output>` 经 `/oa/submit` 代交 |
| `harness/agents/orchestrator/` | 调度 Agent：对话里和用户说话，把要操作应用的事写成 `<task>` 交给执行 Agent |
| `prompts/appworld/` | 官方 `react_code_agent/instructions.txt` 原文和应用说明 |
| 执行 | 模型回复里的 `python` 代码块；查文档在代码里调 `apis.api_docs`；执行 Agent 以不带代码的 `<output>`/`<message>` 回复结束，官方基线在代码里调 `apis.supervisor.complete_task` 结束 |
| 上下文 | 和官方一样不截断、不折叠 |

### 3.3 执行前检查和复核

| 部件 | AppWorld 上的做法 |
|---|---|
| 代码静态检查（新增） | 用 Python 的 ast 在执行前扫一遍：禁止 import os、subprocess、socket，禁止 eval、exec、open 这类调用。真正的防线是容器，这一层只是更早地告诉模型"这样写不行" |
| 拦重复写入 | 环境服务没有单独的写接口，所以在代码执行之后，对比 `save_state` 前后的差异，同样的新增记录出现第二次就提醒模型。收款请求那道题多发一条就判错 |
| 复核 agent | 交卷之前先 `save_state`，复核 agent 只读查询，核对题面要求的每一项，并确认没有误改别的表；有问题就 `load_state` 回滚，再退回去改 |

### 3.4 沙盒

| 层 | 做法 |
|---|---|
| 进程 | 每个容器跑一个 `appworld serve environment`，一个进程同时只跑一道题（服务里只有一个全局的 `world`） |
| 隔离 | 容器只读挂载 `data/`；不能连外网，只和 agent 服务在同一个内部网络；以非 root 用户运行；用 seccomp 禁掉 `execve`、`posix_spawn`、`fork` 这类系统调用；限制 CPU、内存、进程数和单次执行时间 |
| 验证 | 写一条回归测试：用 issue #237 的 `os.posix_spawn` 逃逸方式去攻击，确认在容器里失败 |
| 池化 | 按并发数预先起 N 个容器；每道题借一个，跑完调用 `close` 再归还；连续出错的容器销毁重建 |

### 3.5 经验记忆

| 步骤 | 做法 |
|---|---|
| 收集 | 只用训练集，只收 agent 自己跑出来、而且评测通过的轨迹。不用标准解法，避免被质疑泄题 |
| 提炼 | 用模型把轨迹提炼成短经验，每条带上涉及的应用和 API。例如"找同事：phone 的 search_contacts 带 relationship=coworker""Venmo 的列表接口要用 page_index 翻页，直到返回空" |
| 检索 | 开始一道题时，按题面和涉及的应用检索 3～5 条，放进 system prompt |
| 验证 | 在验证集和普通测试集上对比三种：不带记忆、带原始轨迹、带提炼后的经验。高难度测试集要用训练集没见过的应用（amazon、gmail），用来测记忆能不能泛化 |

## 4. 分阶段和消融

每一步只改一个部件，都在验证集（57 道）上用同一个模型跑，记录 TGC、SGC、平均步数、输入 token 和花费：

| 阶段 | 配置 | 说明 |
|---|---|---|
| 0 | 沙盒、服务池和判分 | 已完成：标准解法 147/147 通过 |
| 1 | 朴素基线 | 单个代码 agent，API 目录 + 按需查文档，不折叠输出 |
| 2 | + 输出截断和按块折叠 | 对比 token 和成功率 |
| 3 | 换成完整文档全部放进上下文 | 反向消融，看目录 + 按需查文档省了多少、掉不掉分 |
| 4 | + 静态检查、拦重复写入、复核 agent | |
| 5 | + 经验记忆 | 主线 |
| 7 | 在普通测试集和高难度测试集上报最终分数，再换 2～3 个模型复测 | 证明提升来自 harness，不是只适配了某一个模型 |

## 5. 数据

AppWorld 的数据许可要求公开再分发时必须加密，所以 `data/external/appworld` 留在 .gitignore 里，README 里写清楚怎么下载。

## 6. 风险

| 风险 | 应对 |
|---|---|
| 榜单最高已经到 94%，空间不大 | 固定一个便宜的开源模型来做，看 harness 能把它拉高多少，再和榜单上用大模型的方案比成本 |
| 官方仓库有已知 bug（某道题的检查程序报错、新版 sqlmodel 让亚马逊下单失败） | 锁定 appworld 0.1.3.post1；阶段 0 已用标准解法跑全量，训练集和验证集没有跑不通的题 |
| 经验记忆过拟合训练集 | 只在验证集上调参，测试集只在最后跑一次；单独报告高难度测试集上的泛化结果 |
| 每道题的执行时间长，并发受限于容器数 | 用容器池；先在验证集上小批量跑 |
