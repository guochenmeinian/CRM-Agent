# 题集

三套题由 `agent/src/sandbox/appworld/sets.ts` 按固定规则从 AppWorld 数据里选出：同一个场景的 3 个变体一起进同一套（SGC 按场景算），每套按难度分层，每个难度内把场景按题号哈希排序、先挑能覆盖还没出现过的应用的场景，三套来自不同划分、互不重叠，同一份数据每次选出同样的题。AppWorld 的数据要求公开再分发时加密，所以这里只有统计和场景编号，完整题面和标准答案由 `make sets` 打印，或者看本地的 `data/reports/task-sets-full.md`（不进 git）。

| 题集 | 划分 | 场景 × 变体 | 难度 1 / 2 / 3（场景） | 问答 / 操作（题） | 单元测试 | 标准解法平均 API 调用 | 用途 |
|---|---|---|---|---|---|---|---|
| learn | train | 10 × 3 = 30 | 4 / 4 / 2 | 3 / 27 | 195 | 64 | 训练集固定抽样，归纳失败模式 |
| holdout | dev | 5 × 3 = 15 | 2 / 2 / 1 | 3 / 12 | 99 | 73 | 开发期变体对比 |
| test | test_normal | 20 × 3 = 60 | 7 / 6 / 7 | 12 / 48 | 366 | 40 | 留出测试集（含 3 个未见应用） |

各应用出现的题数（一道题可以用多个应用；test 的应用从单元测试检查的表和题面推断）：

| 应用 | learn | holdout | test |
|---|---|---|---|
| venmo | 9 | 6 | 27 |
| spotify | 12 | 6 | 18 |
| file_system | 9 | 3 | 15 |
| simple_note | 3 | 3 | 12 |
| phone | 12 | 6 | 10 |
| todoist | 0 | 0 | 6 |
| gmail | 0 | 0 | 6 |
| splitwise | 0 | 0 | 3 |

Gmail、Todoist、Splitwise 只出现在 test 里，test 的结果按见过和没见过的应用分开报。

按难度列出每套的场景（编号 · 应用 · 三个变体的单元测试数）：

- **learn**
  - 难度 1：`e3d6c94` spotify 9/9/9；`771d8fc` phone 6/6/6；`6ea6792` phone+venmo 6/6/6；`cf6abd2` simple_note 8/8/8
  - 难度 2：`76f2c72` file_system 2/2/2；`60d0b5b` phone+venmo 7/7/7；`692c77d` spotify 7/7/7；`b7a9ee9` spotify 4/4/4
  - 难度 3：`3c13f5a` file_system+phone+venmo 6/6/6；`6104387` file_system+spotify 10/10/10
- **holdout**
  - 难度 1：`3ab5b8b` spotify 6/6/6；`df61dc5` phone+venmo 7/7/7
  - 难度 2：`6c2c621` file_system+simple_note 8/8/8；`50e1ac9` spotify 2/2/2
  - 难度 3：`530b157` phone+venmo 10/10/10
- **test**
  - 难度 1：`024c982` venmo 7/7/7；`552869a` phone+venmo 2/2/2；`09b0ee6` spotify 2/2/2；`dac78d9` venmo 2/2/2；`59fae45` spotify 6/6/6；`a30375d` simple_note 3/3/3；`f3f60f0` spotify 8/8/8
  - 难度 2：`3aa1a22` phone+splitwise 7/7/7；`3d9a636` phone+venmo 5/5/5；`522e5e5` venmo 4/4/4；`9ef798c` file_system+gmail+venmo 6/6/6；`634f342` file_system+spotify 7/7/7；`0d01c76` file_system+simple_note 6/6/6
  - 难度 3：`986aa4e` spotify+todoist 10/10/10；`3b8fb7a` simple_note+venmo 7/7/7；`8ce6779` todoist 9/9/9；`042a9fc` phone+spotify 5/5/5；`f323bae` file_system+simple_note 9/9/9；`f861c32` file_system+gmail+venmo 8/8/8；`9dabbc9` venmo 9/9/9
