import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze } from "../src/agent/tools/sql.js";

test("two orders and two complaints do not double sales after grouping by account", async () => {
  const data = new Map<string, unknown>([
    ["orders", [{AccountId:"A",Amount:140},{AccountId:"A",Amount:80},{AccountId:"B",Amount:300}]],
    ["complaints", [{AccountId:"A",Id:"C1"},{AccountId:"A",Id:"C2"}]],
  ]);
  const reads: string[] = [];
  const rows = await analyze(`
    WITH totals AS (SELECT AccountId, SUM(Amount) revenue FROM orders GROUP BY AccountId),
         issues AS (SELECT AccountId, COUNT(*) n FROM complaints GROUP BY AccountId)
    SELECT AccountId, revenue, coalesce(n,0) complaints,
           rank() OVER (ORDER BY revenue DESC) AS position
    FROM totals LEFT JOIN issues USING(AccountId) ORDER BY position
  `, async name => { reads.push(name); return data.get(name); });
  assert.deepEqual(reads, ["orders","complaints"]);
  assert.deepEqual(rows, [
    { AccountId:"B", revenue:300, complaints:0, position:1 },
    { AccountId:"A", revenue:220, complaints:2, position:2 },
  ]);
});

test("analysis only accepts one bounded read on explicitly materialized tables", async () => {
  const read = async () => [{Id:"001"}];
  for (const sql of [
    "DELETE FROM orders", "SELECT * FROM orders; SELECT * FROM orders",
    "SELECT * FROM read_csv('file.csv')", "SELECT * FROM orders, range(4)",
    "SELECT * FROM information_schema.tables", "SELECT current_setting('threads') FROM orders",
    "SELECT * FROM orders o JOIN orders b ON true", "SELECT 1 / 0 FROM orders",
  ]) await assert.rejects(analyze(sql, read), sql);
  await assert.rejects(analyze("SELECT * FROM orders",async () => []),/nonempty/);
  await assert.rejects(analyze("SELECT * FROM orders",async () => Array(10001).fill({Id:"001"})),/10000/);
  assert.deepEqual(await analyze("SELECT Account.Name AS customer, Id FROM orders",async () => [
    {Id:"001",Account:{Name:"North"}},{Id:"002"}]),
    [{customer:"North",Id:"001"},{customer:null,Id:"002"}]);
});
