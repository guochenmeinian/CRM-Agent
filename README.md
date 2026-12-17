# CRM Lab

本地 B2B 数据工作台，面向 [Salesforce CRMArena-Pro](https://github.com/SalesforceAIResearch/CRMArena)。在同一个页面查 SQLite、检索知识库与通话转写、向 pi 助手连续提问，或浏览官方单轮和交互题面。当前提供只读基线，尚未接入官方判分器、用户模拟器或写入审批。

本地分支分工为 `main`（CRM）、`appworld`（AppWorld）、`gym`（EnterpriseOps-Gym）。切换分支后按对应 README 安装依赖。三个项目共用工作目录里的未跟踪文件，CRM 只使用 `data/crm/`。旧项目的容器若仍在运行，请留意端口冲突。

## 启动

开发环境使用 Node 22.19+、npm 和带 SQLite FTS5 的 Python 3.11+。无需模型也能查数据和看题。

```bash
make install
make crm-data      # 可选，下载题面及对象结构。已有文件可跳过
make api           # 每次重建 demo.sqlite，启动 127.0.0.1:8000
# 另一终端
make web           # http://127.0.0.1:3000
```

也可用 Python 生成演示库并通过 Docker Compose 启动两项服务，执行 `make up`，结束用 `make down`。容器只对本机发布网页端口。

要启用对话，在根目录 .env 填写 LLM_BASE_URL、LLM_MODEL 和 LLM_API_KEY，使用兼容 OpenAI Chat Completions 的服务，然后重启。若已有 .env，请保留原配置。可选 Langfuse 参数见 [.env.example](.env.example)。模型会接收对话及工具结果，追踪启用时还会导出调用内容。仅使用允许发送的数据，本地服务没有身份验证或行列权限控制。

## 验证一个工单

在演示库里，客服想知道澄海物流的断连问题是否需要升级。先执行下面的查询。

```sql
SELECT c.Id, c.Subject, c.Status
FROM "Case" c JOIN Account a ON a.Id = c.AccountId
WHERE a.Name = '澄海物流' AND c.Priority = 'High' AND c.Status <> 'Closed'
```

唯一候选是 C101「仓库网关断连」。进入「知识与通话」搜索「断连」，V17 记录中断 45 分钟，K11 要求高优先级网关断连超过 30 分钟时转二线网络组。由此可以建议升级 C101，另一张补开发票的 C102 不受影响。配置模型后可分两轮询问“澄海物流有哪些未关闭的工单？”和“结合通话和知识库，哪张需要升级？列出证据编号”。核查回答是否引用了 C101、V17 和 K11。

## 数据与评测边界

[官方数据文件](https://huggingface.co/datasets/Salesforce/CRMArenaPro/tree/main) 采用 CC BY-NC 4.0。当前下载的 b2b_schema.json 描述 27 个对象，tasks_b2b.json 和 tasks_b2b_interactive.json 各 2,140 条，每套包含 19 类业务题及 3 类保密题。两套题存在对应关系。网页 API 仅返回 idx、task、query。更新后重启后端。

演示库由 [crm.py](agent/crm.py) 的四张合成业务表生成，和题面对应的 Salesforce 记录分开。若已有授权导出的记录，把扁平对象按表名分组保存为 data/crm/records.json，例如下面的格式。

```json
{
  "Account": [{"Id":"A01","Name":"澄海物流"}],
  "Case": [{"Id":"C101","AccountId":"A01","Subject":"仓库网关断连"}]
}
```

执行 `make crm-import` 构建或替换 b2b.sqlite，在 .env 设置 CRM_SOURCE=b2b 后重启。列由非空表的记录推断，字段值限字符串、数字、布尔和 null。自动忽略 Salesforce 的 attributes。未实现远程同步或 SOQL 语义复现，不能据此报告官方分数。

## 实现和测试

Next.js 代理 /api 到 Fastify。[对话接口](agent/src/index.ts) 将最近七轮问答和新问题交给 [pi 循环](agent/src/harness/loop.ts)。每步解析一个 [JSON 动作](agent/src/crm.ts)，执行 inspect_schema、query_sql 或 search_docs，直到模型给出 answer 或达到步数上限。

每次工具调用在独立 Python 进程中完成，避免慢 SQL 阻塞 Node 事件循环。SQLite 只读打开，限制 SQL 操作、指令预算和返回行数，外层进程超时 4 秒。文档优先用 FTS5 短语检索，无命中时回退到子串匹配。没有开启向量检索。

`make test` 检查类型和工具，`make build` 构建前后端，`make smoke` 在回环地址用模拟模型验证 HTTP → pi → 文档检索 → 回答，不调用外部模型。
