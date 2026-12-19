# CRMArena-Pro Baseline Service (`agent`)

官方 Salesforce CRMArena-Pro 评测调度与 HTTP/SSE 服务，通过 `scripts/run_baseline.py` 直接调用上游 `crm_sandbox`。

```bash
npm run dev                                        # 启动 API (:8000)
npm test                                           # 运行单元测试
npm run typecheck                                  # 类型检查
npm run doctor                                     # 自检 4 套题库、B2B/B2C 快照与 Python 契约
npm run eval -- --list                             # 查看 4 个官方划分与 22 类任务分布
npm run eval -- --org_type b2b --limit 1           # 运行 1 道 B2B 单轮评测
```
