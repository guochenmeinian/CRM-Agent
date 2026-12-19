# CRMArena-Pro Baseline UI (`web`)

官方 CRMArena-Pro 单基线评测与调试界面（Next.js 15 / React 19）：

- **Sandbox Query (`/`)**：切换 Salesforce B2B / B2C 实例发起自由查询，实时查看 `<thought>` 与 `<execute>` SOQL / SOSL 调用轨迹。
- **Evaluation (`/eval`, `/eval/batch`)**：浏览全部 4 个官方划分（8,560 题），按上游 `run_tasks.py` 参数（`split`、`task_category`、`agent_eval_mode`、`privacy_aware_prompt`）执行单题或批量评测。
- **Inspector Panel**：查看原始数据集字段（`idx`、`query`、`metadata.required`、`metadata.optional`、`persona`、`answer`）、翻阅 B2B / B2C 27 张对象表快照，以及核对官方 `Evaluator` 判分明细（含连续 F1 / BLEU / ROUGE）。
