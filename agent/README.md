# appworld-lab agent

后端是一个 TypeScript 服务，模型调用和 agent 循环用 [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`），在 AppWorld 环境服务里跑执行 agent 的各个变体，对话和评测共用同一套。项目说明和请求链路见根目录的 [README](../README.md)，各层的设计见 [docs/harness-design.md](../docs/harness-design.md)。

## 分层

```
api/                  HTTP 路由、SSE                                       ← web
harness/
  loop.ts             pi Agent 每回一步交给 agent 的 act：执行代码接着跑，或者结束
  agents/             index.ts 变体登记表；official/、react/、plan/ 执行 agent；orchestrator/ 对话里的调度 agent
  run.ts · batch.ts   一次运行（评测或对话的一轮）、一批评测
sandbox/appworld/     环境服务客户端和服务池、题库（tasks.ts）、题集（sets.ts）、数据改动比对（changes.ts）、一道题的 episode
store/                Postgres：运行记录、批次
obs/                  OTel → Langfuse：一次运行一条 trace，下面是 agent、generation、tool
cli/                  eval.ts 批量评测，groundtruth.ts 用标准解法校验判分链路
prompts/              react.txt、planner.txt；appworld/ 官方提示词原文
```

harness 和沙盒之间只通过 `callTool(name, args)` 交互，执行 agent 只有 `execute` 一个工具，换 agent 变体只改 `harness/agents/`，换环境只改 `sandbox/`。

## 一道题怎么跑

```
ep.setup()          借一个环境服务，/initialize 载入题目（基础库加这道题的补丁，时间冻结）
runner({act})       执行 agent 一步步写代码，ep.callTool("execute") → /execute
ep.submit(output)   react 的 <output> 经评测适配器 /oa/submit 写回当前任务；official 自己在代码里 complete_task
ep.evaluate()       /evaluate 跑这道题的单元测试，全过才算通过
ep.teardown()       /close，环境还回池里，存运行记录
```

## 命令

```bash
npm run dev                          # 本地跑服务（读 ../.env 和 ./.env），默认 :8000
npm test                             # 单元测试，不需要模型和环境服务
npm run typecheck
npm run doctor                       # 自检：模型连通 + 一轮代码执行
npm run eval -- --list               # 打印三套题集
npm run eval -- --set holdout --agent react     # --model / --tag / --resume / --split dev --sample 15
npm run groundtruth -- --split train,dev        # 标准解法走一遍判分链路，--submit 校验评测适配器
```
