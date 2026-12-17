# appworld-lab 前端

Next.js，两个页面，左上角选题库里的一个人：

- **对话** `/`（`components/chat/`）：在这个人的默认世界里多轮对话，调度 agent 把要操作应用的事交给执行 agent，每条回答上方是执行过的代码和输出；右侧面板（`components/panel/`）看题目和用户信息、这道题放进去的数据、这一轮的数据改动。
- **评测** `/eval`：单题是同一套对话界面，选一道题、执行 agent 变体和模型，运行并判分，面板里看没通过的单元测试；批量 `/eval/batch`（`components/eval/`）开一批评测，逐题对比两个批次。

接口：`/api/*` 经 `next.config.mjs` 反向代理到后端（`BACKEND_URL` 在构建期写入）；SSE 接口 `/api/v1/runs/stream` 走 `src/app/api/v1` 下自己的代理（`lib/sse-proxy.ts`），后端中途断开时补一条 error 事件再结束，代理在运行期读 `BACKEND_URL`。

`make dev` 时 `next dev` 热重载；`make typecheck` 做类型检查。
