/** 三套固定分层题集：大小、按场景成组、按难度分层、互不重叠、每次一样。需要本地 AppWorld 数据，没有就跳过。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pickSet, SET_NAMES, SETS } from "../src/sandbox/appworld/sets.js";
import { AppWorldTasks, scenarioOf } from "../src/sandbox/appworld/tasks.js";

const bank = new AppWorldTasks(resolve(import.meta.dirname, "../../data/external/appworld/data"));

test("三套题：按难度分层、场景完整、互不重叠、重复选结果一样", { skip: !bank.available && "没有 AppWorld 数据" }, () => {
  const all = new Set<string>();
  for (const name of SET_NAMES) {
    const tasks = pickSet(bank, name);
    const spec = SETS[name];
    const scen = new Map<string, number>();
    for (const t of tasks) scen.set(scenarioOf(t.task_id), (scen.get(scenarioOf(t.task_id)) ?? 0) + 1);
    const want = Object.values(spec.perDifficulty).reduce((a, b) => a + b, 0);
    assert.equal(scen.size, want, name);
    assert.ok([...scen.values()].every((n) => n === 3), `${name}: 每个场景 3 个变体`);
    for (const [d, k] of Object.entries(spec.perDifficulty)) {
      assert.equal(tasks.filter((t) => t.difficulty === Number(d)).length, k * 3, `${name} 难度 ${d}`);
    }
    assert.ok(tasks.every((t) => t.split === spec.split));
    for (const t of tasks) { assert.ok(!all.has(t.task_id)); all.add(t.task_id); }
    assert.deepEqual(pickSet(bank, name).map((t) => t.task_id), tasks.map((t) => t.task_id));
  }
  assert.equal(all.size, 105);
});
