# komo

komo 是一个基于 [pi](https://github.com/earendil-works/pi) 的个人助手，它在 [AppWorld](https://github.com/StonyBrookNLP/appworld) 的九个应用里替用户写代码办事。

**场景**：AppWorld 为每道题准备一个用户和他在邮件、待办、备忘录、文件、通讯录短信、音乐、购物、分账、转账九个应用里的数据，助手在一个有状态的 Python 沙盒里调用这些应用的 457 个 API 完成用户一句话交代的事，题目自带的单元测试只检查最终的数据和答案。

**任务**：用户会说"Kristin 前几天替我付了买菜的钱，按我们短信里说的金额在 Venmo 上还给她，备注 Groceries，再发短信告诉她 It is done."，助手要登录 phone 和 venmo、从短信里找出 54 美元、转账并回短信，单元测试检查是否正好新增这一笔转账和这一条短信而没有改动别的表。我们要做的是一个能多轮对话、一句话里能接几件事的助手，同时让它在这些题上的分数和 AppWorld 官方的判分方式完全一致。

**做法**：对话和评测对助手的要求冲突在交卷方式上，官方要求 agent 在代码里调用 `complete_task` 交卷，对话却需要 agent 回一句话给用户，所以我们把办事、对话和交卷拆给三个部分。执行 Agent 只负责办一件事，它在沙盒里写代码并在结束时用 `<output>` 给出答案、用 `<message>` 给出回复；调度 Agent 只负责和用户对话，它把用户的话拆成若干 `<task>` 交给执行 Agent 并根据结果回复用户；评测适配器只负责交卷，它按 `complete_task` 的写法把 `<output>` 写回当前任务后调用官方判分。三者之间只通过任务文本和结果文本交互，执行 Agent 的不同实现因此可以换进同一个循环、同一个沙盒和同一批题里直接对比。

**结果**：训练集和验证集的 147 道标准解法经评测适配器代交后全部通过，说明代交不改变判分；对话里一句"我 Venmo 余额多少，再列出 Todoist 里的待办"会被拆成两个任务分别执行后合并回复；`official`、`react` 和 `react+reflect` 三个实现在同一批题上逐题可比。

![对话](docs/images/chat.png)

## 开始

```bash
cp .env.example .env            # 填一个模型的 LLM_API_KEY、LLM_BASE_URL 和 LLM_MODEL
make appworld-data              # 用 uv 安装 AppWorld 并把数据下载到 data/external/appworld
docker compose up -d --build    # 网页 http://localhost:3000，Langfuse http://localhost:3100
```

Langfuse 随服务一起启动，账号是 `admin@komo.local`，密码是 `komo-local`，网页右侧面板的链接会打开当前对话的 session 或当前运行的 trace。代码使用 Apache-2.0 许可，AppWorld 的数据不进仓库。

## 评测

我们在验证集的 57 道题上按场景抽样评测，同一场景的三个变体一起进出，同样的数量每次抽到同一批题，指标是 TGC 和 SGC。

```bash
make eval SPLIT=dev N=15                    # 默认 react+reflect，实现见下一节
make eval SPLIT=dev N=15 A=official         # 同一批题换一个实现
```

`make groundtruth` 不调模型，用标准解法复现整条判分链路。网页的评测页可以单题运行，也可以批量运行并逐题对比两个批次。

## 实现

所有 agent 共用 `harness/loop.ts` 的同一个循环：pi Agent 每回复一步就交给这个 agent 的 `act` 函数，`act` 决定执行代码后接着跑还是结束，一个 agent 的全部差异都在它的提示词和 `act` 里。

| 实现 | 提示词 | 每一步 | 结束 |
|---|---|---|---|
| `official` | AppWorld 的 ReAct Code Agent 原文 | 执行回复里的第一个代码块，输出包成 `Output:` 回给模型 | 代码里调用 `complete_task` |
| `react` | 由官方提示词改出，只改结束方式 | 同上 | 回复 `<output>` 和 `<message>`，评测时由评测适配器交卷 |
| `react+reflect` | 同 `react` | 同上 | 第一次答复时把题目和这件事改过的数据给它看，再答一次才结束 |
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
  api --> pg[(Postgres)] & redis[(Redis)]
  run -. OTel .-> lf[Langfuse]
```

```
agent/src/
  harness/
    loop.ts             模型每回一步交给 agent 的 act 决定下一步
    agents/             index.ts 是变体登记表，shared.ts 是官方模板渲染和取代码块
      official/         AppWorld ReAct
      react/            执行 Agent，finish.ts 解析 <output>/<message>，reflect.ts 反思
      orchestrator/     调度 Agent
    run.ts · batch.ts   单次运行和批量评测
  sandbox/appworld/     环境服务客户端、服务池、题库和一道题的 episode
  store/ · obs/ · api/ · cli/
agent/prompts/          执行 Agent 的提示词和 AppWorld 官方提示词原文
appworld/               环境服务镜像和 /oa/* 接口
web/src/components/     chat 是对话页和单题评测，eval 是批量评测，panel 是右侧面板
docs/                   架构说明和 457 个 API 的中文一览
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
    │       │       ├── 第一次 <output><message>：changesSince(base, ep.readChanges()) → reflectMessage()
    │       │       └── 再次 <output><message>：parseFinal() → done
    │       └── resultMessage(outcomes) → <result> 回到调度 Agent
    ├── 评测 official：deps.runner({messages: officialMessages(), act: officialAct()}) → complete_task
    ├── 评测 react：runData(题面) → ep.submit(answerValue(output)) → /oa/submit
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

457 个 API 按应用和动词分类如下，说明是官方文档的中文翻译。

<details>
<summary>展开全部</summary>

```
apis（457）
├── supervisor（6）
│   ├── show 查看（5）
│   │   ├── show_active_task  — 显示当前由 supervisor 分配给你的活动任务。
│   │   ├── show_profile  — 显示你的 supervisor 的个人资料信息。
│   │   ├── show_addresses  — 显示你的 supervisor 的地址。
│   │   ├── show_payment_cards  — 显示你的 supervisor 的 payment_cards。
│   │   └── show_account_passwords  — 显示你的 supervisor 的 app 账号密码。
│   └── complete 完成（1）
│       └── complete_task  — 使用给定答案将当前活动任务标记为已完成。
├── api_docs（4）
│   ├── show 查看（3）
│   │   ├── show_app_descriptions  — 显示所有可用应用的描述。
│   │   ├── show_api_descriptions  — 显示指定应用的所有 API 描述。
│   │   └── show_api_doc  — 显示详细的 API 文档。
│   └── search 搜索（1）
│       └── search_api_docs  — 搜索相关 API 文档。
├── phone（30）
│   ├── show 查看（9）
│   │   ├── show_account  — 显示你的账号信息。与 show_profile 不同，这会包含隐私信息。
│   │   ├── show_profile  — 显示用户的公开资料信息。
│   │   ├── show_contact_relationships  — 获取通讯录中所有可用关系的列表。
│   │   ├── show_text_message_window  — 显示某个日期和时间附近与联系人的短信。
│   │   ├── show_text_message  — 显示短信详情。
│   │   ├── show_alarms  — 获取闹钟列表。
│   │   ├── show_alarm  — 显示闹钟详情。
│   │   ├── show_voice_message_window  — 显示某个日期和时间附近与联系人的语音消息。
│   │   └── show_voice_message  — 显示语音消息详情。
│   ├── signup 注册（1）
│   │   └── signup  — 注册创建账号。
│   ├── delete 删除（5）
│   │   ├── delete_account  — 删除你的账号。
│   │   ├── delete_contact  — 删除联系人信息。
│   │   ├── delete_text_message  — 删除一条短信。
│   │   ├── delete_alarm  — 删除闹钟。
│   │   └── delete_voice_message  — 删除语音消息。
│   ├── update 修改（3）
│   │   ├── update_account_name  — 更新账号资料中的名字或姓氏。
│   │   ├── update_contact  — 更新联系人信息。
│   │   └── update_alarm  — 更新闹钟设置。
│   ├── login 登录（1）
│   │   └── login  — 登录你的账号。
│   ├── logout 登出（1）
│   │   └── logout  — 退出你的账号。
│   ├── send 发送（3）
│   │   ├── send_password_reset_code  — 向你的手机号发送密码重置验证码。
│   │   ├── send_text_message  — 向给定电话号码发送短信。
│   │   └── send_voice_message  — 向给定电话号码发送语音消息。
│   ├── reset 重置（1）
│   │   └── reset_password  — 使用发送到你邮箱地址的密码重置验证码来重置密码。
│   ├── search 搜索（3）
│   │   ├── search_contacts  — 在通讯录中搜索亲属信息。
│   │   ├── search_text_messages  — 显示或搜索你的短信。
│   │   └── search_voice_messages  — 显示或搜索用户与联系人之间的语音消息。
│   ├── add 添加（1）
│   │   └── add_contact  — 添加新联系人。
│   ├── create 新建（1）
│   │   └── create_alarm  — 创建新闹钟。
│   └── get 获取（1）
│       └── get_current_date_and_time  — 显示当前日期和时间。
├── venmo（54）
│   ├── show 查看（15）
│   │   ├── show_account  — 显示你的账号信息。与 show_profile 不同，这会包含隐私信息。
│   │   ├── show_profile  — 显示用户的公开资料信息，包括你与对方的好友关系状态。
│   │   ├── show_venmo_balance  — 显示你的 Venmo 余额。
│   │   ├── show_bank_transfer_history  — 显示 Venmo 与支付卡之间转账的历史记录。
│   │   ├── show_transaction  — 显示交易详情。
│   │   ├── show_transactions  — 获取你的交易列表。
│   │   ├── show_transaction_comments  — 获取交易评论列表。
│   │   ├── show_transaction_comment  — 显示交易评论的详细信息。
│   │   ├── show_payment_card  — 获取支付卡详情。
│   │   ├── show_payment_cards  — 获取用户的支付卡列表。
│   │   ├── show_received_payment_requests  — 获取你收到的付款请求列表。
│   │   ├── show_sent_payment_requests  — 获取你发给他人的付款请求列表。
│   │   ├── show_social_feed  — 显示你的社交动态流（好友的交易）。
│   │   ├── show_notifications  — 获取你的通知列表。
│   │   └── show_notifications_count  — 获取你的通知数量。
│   ├── signup 注册（1）
│   │   └── signup  — 注册创建账号。
│   ├── delete 删除（6）
│   │   ├── delete_account  — 删除你的账号。
│   │   ├── delete_transaction_comment  — 删除一条交易评论。
│   │   ├── delete_payment_card  — 删除支付卡信息。
│   │   ├── delete_payment_request  — 删除一条付款请求。
│   │   ├── delete_notifications  — 删除你的所有通知。
│   │   └── delete_notification  — 删除一条通知。
│   ├── update 修改（5）
│   │   ├── update_account_name  — 更新账号资料中的名字或姓氏。
│   │   ├── update_transaction  — 更新交易信息。
│   │   ├── update_transaction_comment  — 更新一条交易评论。
│   │   ├── update_payment_card  — 更新支付卡信息。
│   │   └── update_payment_request  — 更新付款请求信息。
│   ├── login 登录（1）
│   │   └── login  — 登录你的账号。
│   ├── logout 登出（1）
│   │   └── logout  — 退出你的账号。
│   ├── send 发送（2）
│   │   ├── send_verification_code  — 向你的邮箱地址发送账号验证码。
│   │   └── send_password_reset_code  — 向你的邮箱地址发送密码重置验证码。
│   ├── verify 验证（1）
│   │   └── verify_account  — 使用发送到你邮箱地址的验证码验证账号。
│   ├── reset 重置（1）
│   │   └── reset_password  — 使用发送到你邮箱的密码重置验证码重设密码。
│   ├── search 搜索（2）
│   │   ├── search_users  — 按姓名或邮箱地址搜索 Venmo 用户。
│   │   └── search_friends  — 按姓名或邮箱地址搜索你或他人的好友。
│   ├── add 添加（3）
│   │   ├── add_friend  — 将一位好友添加到你的好友列表。
│   │   ├── add_to_venmo_balance  — 向你的 Venmo 余额充值。
│   │   └── add_payment_card  — 添加一张新的支付卡。
│   ├── remove 移除（1）
│   │   └── remove_friend  — 将一位好友从你的好友列表中移除。
│   ├── withdraw 提现（1）
│   │   └── withdraw_from_venmo_balance  — 从你的 Venmo 余额提现吗。
│   ├── download 下载（2）
│   │   ├── download_bank_transfer_receipt  — 下载 Venmo 与支付卡之间转账的收据。
│   │   └── download_transaction_receipt  — 下载一笔交易的收据（用户之间的转账）。
│   ├── create 新建（3）
│   │   ├── create_transaction  — 向某位用户转账。
│   │   ├── create_transaction_comment  — 创建一条新的交易评论。
│   │   └── create_payment_request  — 发送付款请求。
│   ├── like 点赞（2）
│   │   ├── like_transaction  — 给一笔交易点赞。
│   │   └── like_transaction_comment  — 给一条交易评论点赞。
│   ├── unlike 取消点赞（2）
│   │   ├── unlike_transaction  — 取消对一笔交易的点赞。
│   │   └── unlike_transaction_comment  — 取消对之前点赞过的交易评论的点赞。
│   ├── approve 同意（1）
│   │   └── approve_payment_request  — 批准一条付款请求。
│   ├── deny 拒绝（1）
│   │   └── deny_payment_request  — 拒绝一条付款请求。
│   ├── remind 提醒（1）
│   │   └── remind_payment_request  — 通过通知向用户发送此付款请求的提醒。
│   └── mark 标记（2）
│       ├── mark_notifications  — 将所有通知标记为已读或未读。
│       └── mark_notification  — 将一条通知标记为已读或未读。
├── spotify（91）
│   ├── show 查看（33）
│   │   ├── show_account  — 显示你的账户信息。与 show_profile 不同，这里包含私密信息。
│   │   ├── show_profile  — 显示用户的公开资料信息。
│   │   ├── show_genres  — 显示所有音乐流派的列表。
│   │   ├── show_song  — 获取某首歌曲的详细信息。
│   │   ├── show_song_privates  — 显示歌曲对用户私有的信息。
│   │   ├── show_liked_songs  — 获取你喜欢的歌曲列表。
│   │   ├── show_album  — 获取某个特定专辑的详细信息。
│   │   ├── show_album_privates  — 显示对用户私有的专辑信息。
│   │   ├── show_liked_albums  — 获取你喜欢的专辑列表。
│   │   ├── show_playlist_library  — 获取用户歌单库中的歌单列表。
│   │   ├── show_playlist  — 获取某个特定歌单的详细信息。你可以查看自己的歌单；如果别人的歌单是公开的，也可以查看。
│   │   ├── show_playlist_privates  — 显示对用户私有的歌单信息。
│   │   ├── show_liked_playlists  — 获取你喜欢的歌单列表。
│   │   ├── show_artist  — 获取某个特定歌手的详细信息。
│   │   ├── show_artist_following  — 查看用户是否正在关注该歌手。
│   │   ├── show_song_library  — 获取用户歌曲库中的歌曲列表。
│   │   ├── show_album_library  — 获取用户专辑库中的专辑列表。
│   │   ├── show_downloaded_songs  — 获取已下载歌曲列表。
│   │   ├── show_following_artists  — 获取用户关注的歌手列表。
│   │   ├── show_song_reviews  — 获取一首歌曲的评论列表。
│   │   ├── show_song_review  — 显示一条歌曲评论。
│   │   ├── show_album_reviews  — 获取一张专辑的评论列表。
│   │   ├── show_album_review  — 显示一条专辑评论。
│   │   ├── show_playlist_reviews  — 显示你自己的歌单或别人公开歌单的评论列表。
│   │   ├── show_playlist_review  — 显示一条歌单评论。
│   │   ├── show_payment_cards  — 获取用户的支付卡列表。
│   │   ├── show_payment_card  — 获取一张支付卡的详细信息。
│   │   ├── show_current_song  — 显示队列中当前歌曲的详细信息。
│   │   ├── show_song_queue  — 获取音乐播放器的歌曲队列。歌曲按队列顺序循环播放。
│   │   ├── show_volume  — 获取音乐播放器的音量。
│   │   ├── show_recommendations  — 获取给用户的个性化歌曲推荐。
│   │   ├── show_premium_plans  — 显示可用的高级会员方案信息。
│   │   └── show_premium_subscriptions  — 查看你的高级会员订阅历史。
│   ├── signup 注册（1）
│   │   └── signup  — 注册并创建账户。
│   ├── delete 删除（6）
│   │   ├── delete_account  — 删除你的账户。
│   │   ├── delete_playlist  — 删除一个歌单。
│   │   ├── delete_song_review  — 删除一条歌曲评论。
│   │   ├── delete_album_review  — 删除一条专辑评论。
│   │   ├── delete_playlist_review  — 删除一条歌单评论。
│   │   └── delete_payment_card  — 删除支付卡信息。
│   ├── update 修改（6）
│   │   ├── update_account_name  — 更新账户资料中的名字或姓氏。
│   │   ├── update_playlist  — 更新歌单标题或隐私设置。
│   │   ├── update_song_review  — 更新一条歌曲评论。
│   │   ├── update_album_review  — 更新一条专辑评论。
│   │   ├── update_playlist_review  — 更新一条歌单评论。
│   │   └── update_payment_card  — 更新支付卡信息。
│   ├── login 登录（1）
│   │   └── login  — 登录你的账户。
│   ├── logout 登出（1）
│   │   └── logout  — 退出你的账户。
│   ├── send 发送（2）
│   │   ├── send_verification_code  — 将账户验证码发送到你的邮箱地址。
│   │   └── send_password_reset_code  — 将密码重置验证码发送到你的邮箱地址。
│   ├── verify 验证（1）
│   │   └── verify_account  — 使用发送到你邮箱的验证码验证账户。
│   ├── reset 重置（1）
│   │   └── reset_password  — 使用发送到你邮箱的密码重置验证码重设密码。
│   ├── search 搜索（4）
│   │   ├── search_songs  — 按关键词搜索歌曲。
│   │   ├── search_albums  — 按查询搜索专辑。
│   │   ├── search_playlists  — 按查询搜索歌单。会搜索所有公开歌单和你自己的私密歌单。
│   │   └── search_artists  — 按查询搜索歌手。
│   ├── like 点赞（3）
│   │   ├── like_song  — 喜欢一首歌曲。
│   │   ├── like_album  — 喜欢一张专辑。
│   │   └── like_playlist  — 喜欢一个歌单。
│   ├── unlike 取消点赞（3）
│   │   ├── unlike_song  — 取消喜欢一首歌曲。
│   │   ├── unlike_album  — 取消喜欢一张专辑。
│   │   └── unlike_playlist  — 取消喜欢一个歌单。
│   ├── create 新建（1）
│   │   └── create_playlist  — 创建一个新歌单。
│   ├── add 添加（5）
│   │   ├── add_song_to_library  — 将一首歌曲加入用户歌曲库。
│   │   ├── add_album_to_library  — 将一张专辑加入用户专辑库。
│   │   ├── add_song_to_playlist  — 将一首歌曲添加到歌单。
│   │   ├── add_payment_card  — 添加一张新的支付卡。
│   │   └── add_to_queue  — 把一首歌、专辑或歌单加入音乐播放器队列。
│   ├── remove 移除（5）
│   │   ├── remove_song_from_library  — 从用户歌曲库中移除一首歌曲。
│   │   ├── remove_album_from_library  — 从用户专辑库中移除一张专辑。
│   │   ├── remove_song_from_playlist  — 从歌单中移除一首歌曲。
│   │   ├── remove_downloaded_song  — 从下载中移除一首歌曲。
│   │   └── remove_song_from_queue  — 移除音乐播放器队列中指定位置的歌曲。
│   ├── download 下载（2）
│   │   ├── download_song  — 下载一首歌曲。
│   │   └── download_premium_subscription_receipt  — 下载高级会员订阅收据。
│   ├── follow 关注（1）
│   │   └── follow_artist  — 关注一位歌手。
│   ├── unfollow 取消关注（1）
│   │   └── unfollow_artist  — 取消关注一位歌手。
│   ├── review 评价（3）
│   │   ├── review_song  — 给一首歌曲打分或评论。
│   │   ├── review_album  — 给一张专辑打分或评论。
│   │   └── review_playlist  — 给一个歌单打分或评论。
│   ├── play 播放（1）
│   │   └── play_music  — 根据各种条件播放音乐。你最多只能传入 queue_position、song_id、album_id 或 playlist_id 中的一个。如果传入 song_id、album_id 或 playlist_id，会把对应的歌曲、专辑或歌单加入队列并播放。否则队列保持不变。如果传入 queue_position，则播放队列中该位置的歌曲。如果都不传，则播放队列中的当前歌曲。
│   ├── pause 暂停（1）
│   │   └── pause_music  — 暂停当前正在播放的歌曲。
│   ├── previous 上一首（1）
│   │   └── previous_song  — 切换到歌曲队列中的上一首。
│   ├── next 下一首（1）
│   │   └── next_song  — 切换到歌单队列中的下一首歌。
│   ├── move 移动（1）
│   │   └── move_song_in_queue  — 把队列中的某首歌移动到新位置。
│   ├── seek （1）
│   │   └── seek_song  — 将当前歌曲定位到指定的秒数。
│   ├── loop 循环（1）
│   │   └── loop_song  — 设置是否循环播放当前歌曲。
│   ├── shuffle 随机（1）
│   │   └── shuffle_song_queue  — 打乱音乐播放器队列中的歌曲顺序。
│   ├── clear 清空（1）
│   │   └── clear_song_queue  — 清空音乐播放器队列。
│   ├── set 设置（1）
│   │   └── set_volume  — 设置音乐播放器的音量。
│   └── subscribe （1）
│       └── subscribe_premium  — 订阅高级会员。
├── gmail（42）
│   ├── show 查看（11）
│   │   ├── show_account  — 显示你的账户信息。与 show_profile 不同，这里包含私密信息。
│   │   ├── show_profile  — 显示用户的公开资料信息。
│   │   ├── show_inbox_threads  — 显示或搜索你收到的邮件线程。不会显示线程内邮件的详细信息。
│   │   ├── show_outbox_threads  — 显示或搜索你发出的邮件线程。不会显示线程内邮件的详细信息。
│   │   ├── show_archived_threads  — 显示或搜索你归档的邮件线程。不会显示线程内邮件的详细信息。
│   │   ├── show_spam_threads  — 显示或搜索被标记为垃圾邮件的线程。不会显示线程内邮件的详细信息。
│   │   ├── show_category_sizes  — 显示收件箱、发件箱、已归档、垃圾邮件中的邮件线程数量，以及未安排和已安排的草稿数量。
│   │   ├── show_thread  — 显示指定邮件线程的详细信息，包括其中的邮件和草稿。
│   │   ├── show_email  — 显示指定邮件的详细信息。
│   │   ├── show_drafts  — 显示用户草稿列表。
│   │   └── show_draft  — 显示草稿的详细信息。
│   ├── signup 注册（1）
│   │   └── signup  — 注册创建账户。
│   ├── delete 删除（4）
│   │   ├── delete_account  — 删除你的账户。
│   │   ├── delete_thread  — 删除一个邮件线程。
│   │   ├── delete_email_in_thread  — 删除线程中的一封邮件。
│   │   └── delete_draft  — 删除草稿信息。
│   ├── update 修改（2）
│   │   ├── update_account_name  — 更新账户资料中的名或姓。
│   │   └── update_draft  — 更新草稿信息。
│   ├── login 登录（1）
│   │   └── login  — 登录到你的账户。
│   ├── logout 登出（1）
│   │   └── logout  — 从你的账户退出登录。
│   ├── send 发送（3）
│   │   ├── send_password_reset_code  — 向你的邮箱发送密码重置码。
│   │   ├── send_email  — 向一个或多个收件人发送新邮件。
│   │   └── send_email_from_draft  — 立即从草稿发送新邮件。
│   ├── reset 重置（1）
│   │   └── reset_password  — 使用发送到你邮箱的密码重置码来重置密码。
│   ├── search 搜索（1）
│   │   └── search_users  — 按姓名或邮箱地址搜索 Gmail 用户。
│   ├── label （1）
│   │   └── label_thread  — 给邮件线程添加标签。
│   ├── unlabel （1）
│   │   └── unlabel_thread  — 移除邮件线程的标签。
│   ├── mark 标记（8）
│   │   ├── mark_thread_read  — 将邮件线程标记为已读。
│   │   ├── mark_thread_unread  — 将邮件线程标记为未读。
│   │   ├── mark_thread_archived  — 将邮件线程标记为已归档。
│   │   ├── mark_thread_unarchived  — 将邮件线程标记为未归档。
│   │   ├── mark_thread_spam  — 将邮件线程标记为垃圾邮件。
│   │   ├── mark_thread_not_spam  — 将邮件线程标记为非垃圾邮件。
│   │   ├── mark_thread_starred  — 将邮件线程标记为加星标。
│   │   └── mark_thread_unstarred  — 将邮件线程标记为取消星标。
│   ├── reply 回复（1）
│   │   └── reply_to_email  — 回复线程中已有的一封邮件。
│   ├── forward 转发（2）
│   │   ├── forward_email_from_thread  — 将邮件线程中的一封邮件转发给一个或多个收件人。
│   │   └── forward_email_thread  — 将整个邮件线程转发给一个或多个收件人。
│   ├── create 新建（1）
│   │   └── create_draft  — 创建新草稿。
│   ├── download 下载（1）
│   │   └── download_attachment  — 下载文件附件。
│   ├── upload 上传（1）
│   │   └── upload_attachments_to_draft  — 向草稿上传附件。
│   └── remove 移除（1）
│       └── remove_attachment_from_draft  — 从草稿中删除附件。
├── amazon（66）
│   ├── show 查看（20）
│   │   ├── show_account  — 显示你的账户信息。与 show_profile 不同，这里包含私密信息。
│   │   ├── show_profile  — 显示用户的公开资料信息。
│   │   ├── show_product  — 根据产品 ID 显示产品信息。
│   │   ├── show_seller  — 显示卖家的详细信息。
│   │   ├── show_product_feature_choices  — 显示给定产品类型下所有产品汇总出的颜色、相对尺寸和卖家选项。由于这是汇总结果，这些选项不一定适用于所有产品。如果不传入 product type，则返回数据库中所有产品的选项。
│   │   ├── show_cart  — 显示你的购物车。
│   │   ├── show_wish_list  — 获取愿望清单中的产品列表。
│   │   ├── show_orders  — 查看或搜索你过去的订单。
│   │   ├── show_order  — 获取某个历史订单的详情。
│   │   ├── show_payment_cards  — 获取你的 payment_cards 列表。
│   │   ├── show_payment_card  — 获取支付卡详情。
│   │   ├── show_addresses  — 获取你的地址列表。
│   │   ├── show_product_reviews  — 获取产品评论列表。
│   │   ├── show_product_questions  — 获取产品问题列表。
│   │   ├── show_product_question_answers  — 获取某个产品问题的回答列表。
│   │   ├── show_returns  — 获取你的产品退货列表。
│   │   ├── show_return  — 显示产品退货状态。
│   │   ├── show_return_deliverers  — 获取产品退货配送员列表。
│   │   ├── show_prime_plans  — 查看可用的 Prime 计划信息。Prime 会员免配送费。
│   │   └── show_prime_subscriptions  — 查看你的 Prime 订阅历史。
│   ├── signup 注册（1）
│   │   └── signup  — 注册创建账户。
│   ├── delete 删除（8）
│   │   ├── delete_account  — 删除你的账户。
│   │   ├── delete_product_from_cart  — 从购物车中移除产品。
│   │   ├── delete_product_from_wish_list  — 从用户愿望清单中移除产品。
│   │   ├── delete_payment_card  — 删除支付卡信息。
│   │   ├── delete_address  — 删除地址信息。
│   │   ├── delete_product_review  — 删除产品评论。
│   │   ├── delete_product_question  — 删除产品问题。
│   │   └── delete_product_question_answer  — 删除产品问题的回答。
│   ├── update 修改（8）
│   │   ├── update_account_name  — 更新账户资料中的名字或姓氏。
│   │   ├── update_product_quantity_in_cart  — 更新用户购物车中的产品数量。
│   │   ├── update_product_quantity_in_wish_list  — 更新用户 wish_list 中的产品数量。
│   │   ├── update_payment_card  — 更新支付卡信息。
│   │   ├── update_address  — 更新地址信息。
│   │   ├── update_product_review  — 更新产品评论。
│   │   ├── update_product_question  — 更新产品问题。
│   │   └── update_product_question_answer  — 更新产品问题的回答。
│   ├── login 登录（1）
│   │   └── login  — 登录你的账户。
│   ├── logout 登出（1）
│   │   └── logout  — 退出你的账户。
│   ├── send 发送（2）
│   │   ├── send_verification_code  — 向你的邮箱发送账户验证代码。
│   │   └── send_password_reset_code  — 向你的邮箱发送密码重置代码。
│   ├── verify 验证（1）
│   │   └── verify_account  — 使用发送到你邮箱的验证代码来验证账户。
│   ├── reset 重置（1）
│   │   └── reset_password  — 使用发送到你邮箱的密码重置代码来重置密码。
│   ├── search 搜索（3）
│   │   ├── search_sellers  — 根据查询搜索卖家。
│   │   ├── search_product_types  — 搜索数据库中存在的产品类型。
│   │   └── search_products  — 根据查询和各种筛选条件搜索产品。
│   ├── clear 清空（2）
│   │   ├── clear_cart  — 清空你的购物车。
│   │   └── clear_wish_list  — 清空愿望清单。
│   ├── add 添加（5）
│   │   ├── add_product_to_cart  — 按 ID 和数量将产品加入购物车。
│   │   ├── add_product_to_wish_list  — 按 ID 和数量将产品加入愿望清单。
│   │   ├── add_gift_wrapping_to_product  — 为购物车中的产品添加礼品包装。如果该产品已设置礼品包装，则会更新其数量。
│   │   ├── add_payment_card  — 添加一张新的支付卡。
│   │   └── add_address  — 添加一个新地址。
│   ├── apply （1）
│   │   └── apply_promo_code_to_cart  — 将促销代码应用到购物车。
│   ├── remove 移除（2）
│   │   ├── remove_promo_code_from_cart  — 从购物车中移除促销代码。
│   │   └── remove_gift_wrapping_from_product  — 移除购物车中产品的礼品包装。
│   ├── move 移动（2）
│   │   ├── move_product_from_cart_to_wish_list  — 将产品从购物车移到愿望清单。
│   │   └── move_product_from_wish_list_to_cart  — 将产品从愿望清单移到购物车。
│   ├── place 下单（1）
│   │   └── place_order  — 下单购买购物车中的所有商品。
│   ├── download 下载（2）
│   │   ├── download_order_receipt  — 下载某个历史订单的收据。
│   │   └── download_prime_subscription_receipt  — 下载 Prime 订阅收据。
│   ├── write （3）
│   │   ├── write_product_review  — 撰写产品评论。
│   │   ├── write_product_question  — 发布一个关于产品的问题。
│   │   └── write_product_question_answer  — 为产品问题写一个回答。
│   ├── initiate 发起（1）
│   │   └── initiate_return  — 发起产品退货。
│   └── subscribe （1）
│       └── subscribe_prime  — 订阅 Prime 会员。
├── splitwise（65）
│   ├── show 查看（21）
│   │   ├── show_account  — 查看你的账户信息。与 show_profile 不同，这里包含私人信息。
│   │   ├── show_profile  — 查看用户的公开资料信息。
│   │   ├── show_activity  — 查看你的支出和付款历史汇总。
│   │   ├── show_groups  — 获取你所在群组的列表。
│   │   ├── show_group  — 根据群组 ID 查看群组详情。
│   │   ├── show_expense  — 根据支出 ID 查看详细支出信息。
│   │   ├── show_group_expenses  — 按多种条件查看或搜索你在某个群组中的支出。
│   │   ├── show_no_group_expenses  — 按多种条件查看或搜索不属于任何群组的支出。
│   │   ├── show_expense_comments  — 获取支出评论列表。
│   │   ├── show_expense_comment  — 查看某条支出评论的信息。
│   │   ├── show_payment  — 根据付款 ID 查看付款详情。
│   │   ├── show_group_payments  — 查看指定群组中的所有付款。
│   │   ├── show_no_group_payments  — 查看你参与的、不属于任何群组的付款。
│   │   ├── show_person_balance  — 按群组查看你和某个人之间互相欠款的金额。非群组的支出/付款会显示为 group_id 为 None 的群组。
│   │   ├── show_people_balance  — 查看你对每个人以及每个人对你欠款的总额。
│   │   ├── show_group_balance  — 查看指定群组内不同成员彼此欠款的明细。如果不传 group_id，则查看非群组支出/付款中你与他人之间的收支情况。
│   │   ├── show_groups_balance  — 查看你所在的每个群组中，你与他人互相欠款的总额。非群组的支出/付款会显示为 group_id 为 None 的群组。
│   │   ├── show_payment_comments  — 获取付款评论列表。
│   │   ├── show_payment_comment  — 获取付款评论的信息。
│   │   ├── show_notifications  — 获取你的通知列表。
│   │   └── show_notifications_count  — 获取你的通知数量。
│   ├── signup 注册（1）
│   │   └── signup  — 注册并创建账户。
│   ├── delete 删除（10）
│   │   ├── delete_account  — 删除你的账户。
│   │   ├── delete_group  — 删除你所在的群组。任何成员之后都可以恢复删除。
│   │   ├── delete_expense_receipt_file  — 删除某笔支出的收据文件。
│   │   ├── delete_expense  — 将你参与的支出标记为已删除。任何参与该支出的人或其群组成员之后都可以恢复删除。
│   │   ├── delete_expense_comment  — 删除你在支出下发布的评论。
│   │   ├── delete_payment_receipt_file  — 删除某笔付款的收据文件。
│   │   ├── delete_payment  — 将你参与的付款标记为已删除。任何参与该付款的人或其群组成员之后都可以恢复删除。
│   │   ├── delete_payment_comment  — 删除你在付款上发表的评论。
│   │   ├── delete_notifications  — 删除你的全部通知。
│   │   └── delete_notification  — 删除一条通知。
│   ├── update 修改（6）
│   │   ├── update_account_name  — 更新账户资料中的名字或姓氏。
│   │   ├── update_group  — 更新群组信息。
│   │   ├── update_expense  — 更新支出信息。
│   │   ├── update_expense_comment  — 更新你在支出下发布的评论。
│   │   ├── update_payment  — 更新付款信息。
│   │   └── update_payment_comment  — 更新付款评论。
│   ├── login 登录（1）
│   │   └── login  — 登录你的账户。
│   ├── logout 登出（1）
│   │   └── logout  — 从你的账户退出登录。
│   ├── send 发送（2）
│   │   ├── send_verification_code  — 向你的邮箱发送账户验证代码。
│   │   └── send_password_reset_code  — 向你的邮箱发送密码重置代码。
│   ├── verify 验证（1）
│   │   └── verify_account  — 使用发送到你邮箱的验证代码来验证账户。
│   ├── reset 重置（1）
│   │   └── reset_password  — 使用发送到你邮箱的密码重置代码来重置密码。
│   ├── search 搜索（1）
│   │   └── search_users  — 按姓名或邮箱地址搜索 Splitwise 用户。
│   ├── create 新建（1）
│   │   └── create_group  — 创建一个新的朋友或家人群组，用于一起分摊费用。
│   ├── undelete （3）
│   │   ├── undelete_group  — 恢复一个你所在的已删除群组。
│   │   ├── undelete_expense  — 恢复你参与的、之前已删除的支出。
│   │   └── undelete_payment  — 恢复你参与的、之前已删除的付款。
│   ├── add 添加（1）
│   │   └── add_member_to_group  — 向群组添加成员。
│   ├── remove 移除（1）
│   │   └── remove_member_from_group  — 从群组移除成员。
│   ├── exit （1）
│   │   └── exit_group  — 退出你所在的群组。
│   ├── regenerate （1）
│   │   └── regenerate_invitation_code  — 重新生成群组邀请码。任何持有此代码的人都可以加入群组。旧代码将失效。
│   ├── accept 接受（1）
│   │   └── accept_group_invitation  — 接受某个成员与你分享的群组邀请。
│   ├── record 记录（2）
│   │   ├── record_expense  — 记录一笔新的支出，供多人分摊。
│   │   └── record_payment  — 记录一笔新的付款，用于某项支出。这只会在 splitwise 中记录，不会实际转账。
│   ├── download 下载（2）
│   │   ├── download_expense_receipt_file  — 下载某笔支出的收据附件文件。
│   │   └── download_payment_receipt_file  — 下载某笔付款的收据附件文件。
│   ├── attach 附加（2）
│   │   ├── attach_expense_receipt_file  — 为某笔支出附加收据文件。
│   │   └── attach_payment_receipt_file  — 为某笔付款附加收据文件。
│   ├── post 发布（2）
│   │   ├── post_expense_comment  — 在支出下发表评论。
│   │   └── post_payment_comment  — 创建一条新的付款评论。
│   ├── settle （1）
│   │   └── settle_up  — 与某个群组中的用户结清未结余额。这只会在 splitwise 中记录，不会实际转账。
│   └── mark 标记（2）
│       ├── mark_notifications  — 将所有通知标记为已读或未读。
│       └── mark_notification  — 将一条通知标记为已读或未读。
├── file_system（26）
│   ├── show 查看（4）
│   │   ├── show_account  — 查看你的账号信息。与 show_profile 不同，这里包含私密信息。
│   │   ├── show_profile  — 查看用户的公开资料信息。
│   │   ├── show_directory  — 查看目录中的文件和/或子目录列表，可选递归。
│   │   └── show_file  — 查看文件内容和其他详情（如果存在）。
│   ├── signup 注册（1）
│   │   └── signup  — 注册并创建账号。
│   ├── delete 删除（3）
│   │   ├── delete_account  — 删除你的账号。
│   │   ├── delete_directory  — 删除目录及其子目录和文件。
│   │   └── delete_file  — 删除文件。
│   ├── update 修改（2）
│   │   ├── update_account_name  — 更新账号资料中的名字或姓氏。
│   │   └── update_file  — 更新文件内容。
│   ├── login 登录（1）
│   │   └── login  — 登录你的账号。
│   ├── logout 登出（1）
│   │   └── logout  — 退出你的账号。
│   ├── send 发送（2）
│   │   ├── send_verification_code  — 向你的邮箱发送账号验证代码。
│   │   └── send_password_reset_code  — 向你的邮箱发送密码重置代码。
│   ├── verify 验证（1）
│   │   └── verify_account  — 使用发送到你邮箱的验证码验证账号。
│   ├── reset 重置（1）
│   │   └── reset_password  — 使用发送到你邮箱的密码重置代码重置密码。
│   ├── create 新建（2）
│   │   ├── create_directory  — 创建目录；若不存在则创建，可选递归创建。
│   │   └── create_file  — 使用给定内容创建新文件。
│   ├── directory （1）
│   │   └── directory_exists  — 检查目录是否存在。
│   ├── file （1）
│   │   └── file_exists  — 检查文件是否存在。
│   ├── copy 复制（2）
│   │   ├── copy_file  — 将文件复制到另一个位置。
│   │   └── copy_directory  — 将目录复制到另一个位置。
│   ├── move 移动（2）
│   │   ├── move_file  — 将文件移动到另一个位置。
│   │   └── move_directory  — 将目录移动到另一个位置。
│   ├── compress 压缩（1）
│   │   └── compress_directory  — 压缩目录。
│   └── decompress 解压（1）
│       └── decompress_file  — 解压压缩文件。
├── simple_note（17）
│   ├── show 查看（3）
│   │   ├── show_account  — 查看你的账号信息。与 show_profile 不同，这里包含私密信息。
│   │   ├── show_profile  — 查看用户的公开资料信息。
│   │   └── show_note  — 查看笔记的详细信息，包括内容。
│   ├── signup 注册（1）
│   │   └── signup  — 注册并创建账号。
│   ├── delete 删除（2）
│   │   ├── delete_account  — 删除你的账号。
│   │   └── delete_note  — 删除笔记。
│   ├── update 修改（2）
│   │   ├── update_account_name  — 更新账号资料中的名字或姓氏。
│   │   └── update_note  — 更新笔记的标题、内容、标签和/或置顶状态。
│   ├── login 登录（1）
│   │   └── login  — 登录你的账号。
│   ├── logout 登出（1）
│   │   └── logout  — 退出你的账号。
│   ├── send 发送（2）
│   │   ├── send_verification_code  — 向你的邮箱发送账号验证代码。
│   │   └── send_password_reset_code  — 向你的邮箱发送密码重置代码。
│   ├── verify 验证（1）
│   │   └── verify_account  — 使用发送到你邮箱的验证码验证账号。
│   ├── reset 重置（1）
│   │   └── reset_password  — 使用发送到你邮箱的密码重置代码重置密码。
│   ├── search 搜索（1）
│   │   └── search_notes  — 搜索你的笔记。不会显示笔记内容。默认会先显示置顶笔记，除非 dont_reorder_pinned 为 true。
│   ├── create 新建（1）
│   │   └── create_note  — 创建新笔记。
│   └── add 添加（1）
│       └── add_content_to_note  — 向笔记追加或前置内容。
└── todoist（56）
    ├── show 查看（13）
    │   ├── show_account  — 查看你的账号信息。与 show_profile 不同，这里包含私密信息。
    │   ├── show_profile  — 显示用户的公开资料信息。
    │   ├── show_projects  — 显示或搜索你的项目列表。
    │   ├── show_project  — 根据 ID 显示项目详情。
    │   ├── show_sections  — 获取某个项目中的分区列表。
    │   ├── show_tasks  — 获取某个项目中的任务列表。
    │   ├── show_task  — 显示任务的详细信息。
    │   ├── show_sub_tasks  — 获取某个任务中的子任务列表。
    │   ├── show_label  — 根据 ID 显示标签详情。
    │   ├── show_task_comments  — 获取任务评论列表。
    │   ├── show_task_comment  — 显示一条任务评论。
    │   ├── show_notifications  — 获取你的通知列表。
    │   └── show_notifications_count  — 获取你的通知数量。
    ├── signup 注册（1）
    │   └── signup  — 注册并创建账号。
    ├── delete 删除（11）
    │   ├── delete_account  — 删除你的账号。
    │   ├── delete_project  — 删除一个项目。
    │   ├── delete_section  — 删除项目中的一个分区。
    │   ├── delete_project_invite  — 删除你发送或收到的项目邀请。
    │   ├── delete_task  — 删除一个任务。
    │   ├── delete_sub_task  — 删除一个子任务。
    │   ├── delete_label  — 删除一个标签。
    │   ├── delete_task_comment  — 删除一条任务评论。
    │   ├── delete_attachment  — 删除任务评论的附件。
    │   ├── delete_notifications  — 删除你的全部通知。
    │   └── delete_notification  — 删除一条通知。
    ├── update 修改（7）
    │   ├── update_account_name  — 更新账号资料中的名字或姓氏。
    │   ├── update_project  — 更新项目信息。
    │   ├── update_section  — 更新分区信息。
    │   ├── update_task  — 更新任务信息。
    │   ├── update_sub_task  — 更新子任务信息。
    │   ├── update_label  — 更新标签信息。
    │   └── update_task_comment  — 更新一条任务评论。
    ├── login 登录（1）
    │   └── login  — 登录你的账号。
    ├── logout 登出（1）
    │   └── logout  — 退出你的账号。
    ├── send 发送（3）
    │   ├── send_verification_code  — 向你的邮箱发送账号验证代码。
    │   ├── send_password_reset_code  — 向你的邮箱发送重置密码验证码。
    │   └── send_project_invite  — 邀请协作者加入项目，对方会通过邮箱收到通知。
    ├── verify 验证（1）
    │   └── verify_account  — 使用发送到你邮箱的验证码验证账号。
    ├── reset 重置（1）
    │   └── reset_password  — 使用发送到你邮箱的重置密码验证码来重置密码。
    ├── search 搜索（2）
    │   ├── search_users  — 按姓名或邮箱搜索 Todoist 用户。
    │   └── search_labels  — 搜索你的标签或任务标签。
    ├── create 新建（5）
    │   ├── create_project  — 创建一个新项目。
    │   ├── create_section  — 在项目中创建一个新分区。
    │   ├── create_task  — 在项目中创建一个新任务。
    │   ├── create_sub_task  — 在任务中创建一个新的子任务。
    │   └── create_label  — 创建一个新标签。
    ├── remove 移除（2）
    │   ├── remove_collaborator_from_project  — 从项目中移除一位协作者（或自己）。
    │   └── remove_label_from_task  — 从任务中移除一个标签。
    ├── accept 接受（1）
    │   └── accept_project_invite  — 使用项目协作者生成的邀请码接受加入项目的邀请。
    ├── assign （1）
    │   └── assign_or_unassign_task  — 将任务分配给用户或取消分配；如果 assignee_email 为 null，则表示取消分配。
    ├── add 添加（1）
    │   └── add_label_to_task  — 给任务添加一个标签。
    ├── post 发布（1）
    │   └── post_task_comment  — 在任务下发表评论，可选附加文件。
    ├── upload 上传（1）
    │   └── upload_attachment  — 上传任务评论的附件。
    ├── download 下载（1）
    │   └── download_attachment  — 下载任务评论的附件。
    └── mark 标记（2）
        ├── mark_notifications  — 将所有通知标记为已读或未读。
        └── mark_notification  — 将一条通知标记为已读或未读。
```

</details>
