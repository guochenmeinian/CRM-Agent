# LangGraph CRM Agent

官方 CRMArena-Pro ReAct agent 的 LangGraph 实现。TypeScript 驱动循环；prompt、Salesforce、模拟用户和判分通过 scripts/crm_env.py 调用上游代码。结构见 [docs/architecture.md](../docs/architecture.md)。

```bash
npm run dev                                        # 启动 API (:8000)
npm test                                           # 运行单元测试
npm run typecheck                                  # 类型检查
npm run doctor                                     # 自检 4 套题库、B2B/B2C 快照与 Python 契约
npm run eval -- --list                             # 查看 4 个官方划分与 22 类任务分布
npm run eval -- --org_type b2b --limit 1           # 运行 1 道 B2B 单轮评测
npm run eval -- --org_type b2b --limit 1 --extensions  # 同一题，开启扩展工具
```
