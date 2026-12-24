# Pi 的工具与业务指引

[工具注册表](../agent/src/pi/tools.ts) 定义可执行操作。[业务指引](../agent/prompts/skills) 只解释业务口径和证据要求。二者没有路由映射，加载指引也不会新增工具权限。旧版 crm-core 的 compute 协议仅用于对照。

| 入口 | 职责 |
|---|---|
| `describe_object` | 首轮标记不支持 SOSL 的对象。按需查询对象搜索能力、字段类型、关系和过滤能力 |
| `query_crm_soql` | 从 CRM 取数或聚合。通过 `OrderId IN :orders.Id` 引用先前的记录，最多展开 500 个值 |
| `search_crm_sosl` | 在允许搜索的对象上按关键词发现候选记录，适合跨对象检索或无法按字段过滤的文本 |
| `analyze_datasets` | 对先前的命名数据集做关联、窗口分析、统计或按条件回读 |
| `load_skill` | 按名称加载一份业务指引 |
| `chart` | 仅对话模式可用，绘制 1 至 30 个不重复标签的聚合数据点，参见[图表指引](chart-guidance.md) |

**如何选择查询工具**

例如工单明确提到产品 OptiPower Manager，先确认 Product2.Name 可过滤，再用 `SELECT Id, Name FROM Product2 WHERE Name = 'OptiPower Manager'` 精确定位产品，后续通过 ID 查询订单项。若只有一段故障描述，可以用 SOSL 找候选，再用 SOQL 核实记录和统计数量。不要用搜索命中数代替完整统计。

对象的 `capabilities.searchable` 控制能否使用 SOSL，字段的 `filterable` 控制能否写进 SOQL 的 WHERE。两者独立。比如 Issue__c 不支持 FIND，仍可通过可过滤的 Name 查询。目录缺少搜索能力信息时返回 `null`，不把未知当成禁用。

Pi 通过原生函数调用传参，工具结果在轨迹中标为 `role: tool`。模型直接输出普通文本，运行时只在正常结束、无工具调用且文本非空时提交回复。两个 CRM 工具分别映射到官方 `issue_soql_query` 和 `issue_sosl_query`，仅向桥接层传递查询语句。分析工具使用本地 DuckDB，无法直接访问 Salesforce。

## Skill 负责业务判断

[目录](../agent/src/agent/tools/skills.ts) 同时生成工具描述与名称枚举。模型决定何时调用。题目和用户明确给出的规则优先。Skill 是工作指引，执行器不会强制模型遵循每一条。

| Skill | 触发场景 | 容易犯的错误 | 最低核对要求 |
|---|---|---|---|
| [sales](../agent/prompts/skills/sales.md) | 转化率、销售额 | 把当前已转化当成当期转化，重复累加订单头 | 明确人群、时间字段、分子分母、币种和金额粒度 |
| [service](../agent/prompts/skills/service.md) | 客服转单和处理时长 | 用现任负责人推断历史经手人 | 区分分配事件、唯一工单、结案时长和个人接手时长 |
| [quotes](../agent/prompts/skills/quotes.md) | 商品配置和折扣审批 | 根据报价标题猜商品，逐行检查每单限量 | 按产品 ID 汇总，核对条款版本、范围和审批阈值 |

新增业务指引时，在 `agent/prompts/skills/` 添加文件，例如 `renewals.md`。第一行用一级标题简述适用场景，正文写口径、歧义与核对要求。重启后自动发现，模型只在加载时收到正文。文件名使用小写字母开头，仅含小写字母、数字、下划线和短横线。仅安装经维护者审核的本地文件。

## 案例一 · 复核报价

以下为模拟数据。用户问「报价 Q-214 的每单数量是否超限？」两行产品 ID 都是 P-08，分别为 9 和 8 件。另一个产品 P-21 有 4 件。假设已查到生效政策中 P-08 每单最多 15 件，P-21 最多 5 件。

1. 加载 `quotes`，检查限额适用范围。查询报价明细，按产品 ID 关联产品名称，检索适用政策。
2. 用 analyze_datasets 汇总已取回的 quote_lines。

```json
{"dataset":"product_units","query":"SELECT Product2Id, SUM(Quantity) AS units FROM quote_lines GROUP BY Product2Id"}
```

3. 中间结果为 P-08 共 17 件、P-21 共 4 件。回答应指出 P-08 超出 2 件，并列出政策标题和适用日期。P-21 符合该数量规则。仅凭这条规则无法判断价格审批。
4. 将两条 P-08 明细合并为 17 件，结论应保持一致。将政策生效日移到报价之后，应提示缺乏当时的适用条款。

这类任务解释了为什么保留通用求和与政策搜索。将整道题封装成一个 `check_quote` 会掩盖关联、粒度和条款选择上的错误。

## 案例二 · 从数据到图表

[pi 集成测试](../agent/test/pi.test.ts) 使用三笔模拟订单。英国两笔 140、80 美元，美国一笔 300 美元。查询明细后按国家汇总，再绘图。模型依次调用 query_crm_soql、analyze_datasets 和 chart。

```json
{"dataset":"orders","query":"SELECT Country, Amount FROM Order"}
```

```json
{"dataset":"by_country","query":"SELECT Country, SUM(Amount) AS sales FROM orders GROUP BY Country ORDER BY Country"}
```

```json
{"source":"by_country","title":"Sales","label":"Country","value":"sales","kind":"bar","unit":"USD"}
```

图表应显示 UK 220、US 300，合计 520。字段名来自测试夹具，真实查询应先核对对象字段。测试固定了模型的调用序列，验证的是工具执行和数据传递。模型自主选择的正确率需要额外评测。

## 使用边界

- SOQL、SOSL 和 SQL 使用相同的 `{query, dataset}` 参数。表名在当前会话内唯一，最多 48 个字符。只保存返回的行集。预览截断不影响已保存数据，但上游查询遗漏的行无法靠 SQL 补齐。空结果缺少字段类型，暂不导入 DuckDB。
- [分析器](../agent/src/agent/tools/sql.ts) 每次创建独立的内存实例。仅接受单条 SELECT 或 WITH ... SELECT，从当前会话读取 1 至 6 张命名表。禁用外部访问和扩展自动安装，限制函数、线程、内存和输出行数。超过 10000 行需显式分页或聚合。5 秒中断与 128 MB 的引擎配置无法代替进程级资源隔离。
- [回归用例](../agent/test/sql.test.ts) 中客户 A 有 140 和 80 两笔订单、两次投诉。先分别按客户聚合再关联，得到销售额 220 和投诉数 2。直接按明细关联会把销售额重复计算为 440。客户 B 的销售额为 300，无投诉，左关联保留 B 并将投诉数补为零。
- 单份结果仍受 32 MiB 存储上限约束，JSON 数值精度不适合直接用于财务入账。上线前还需落实会话授权、进程隔离和并发资源管理。

## 进阶演示

| 问题 | 验收方式 |
|---|---|
| 按状态统计高优先级工单，再追问占比最高的两种状态 | 先算全量分母再取前二。追问复用首轮结果，核对占比之和不超过 100% |
| 按月画新增线索的当前转化率，标出样本不足 20 条的月份 | 按创建月分组，逐月核对分子和分母，空月不能当作零转化，折线按时间排序 |
| 找出待审核报价金额最高的三份，结合知识库核对折扣政策 | 逐条核对明细合计、政策标题、适用日期和审批阈值。缺少条款时标为待确认 |

以上属于人工验收场景，单独记录结果，不计入 CRMArena-Pro 得分。
