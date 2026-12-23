import assert from "node:assert/strict";
import { test } from "node:test";
import { preview, resolve } from "../src/agent/tools/results.js";

const results = { r1: [{ Id: "1", Order: { OwnerId: "a" } }, { Id: "2", Order: { OwnerId: "a" } }], r2: { x: 1, y: 2 }, r3: [] };

test("arguments accept result ids and fields of related records", () => {
  assert.equal(resolve({ cases: "r1" }, results).cases, results.r1);
  assert.deepEqual(resolve({ ids: "r1.order.OwnerID", n: 3 }, results), { ids: ["a"], n: 3 });
  assert.deepEqual(resolve({ term: "r1 pricing" }, results), { term: "r1 pricing" });
  assert.throws(() => resolve({ cases: "r7" }, results), /no result r7\. Available: r1, r2, r3/);
  assert.throws(() => resolve({ cases: "r1.Nope" }, results), /Fields: Id, Order/);
});

test("queries bind results, quote values and refuse server-clock dates", () => {
  const q = (query: string, r = results as Record<string, unknown>) => resolve({ query }, r).query;
  assert.equal(q("SELECT Id FROM X WHERE A IN :r1.Id AND B IN (:r2)"), "SELECT Id FROM X WHERE A IN ('1', '2') AND B IN ('x', 'y')");
  assert.equal(q("SELECT Id FROM X WHERE (A IN :r1.Id) AND C = 1"), "SELECT Id FROM X WHERE (A IN ('1', '2')) AND C = 1");
  assert.equal(q("SELECT Id FROM X WHERE N IN :r1", { r1: ["O'Neil"] }), "SELECT Id FROM X WHERE N IN ('O\\'Neil')");
  assert.equal(q("SELECT Id FROM X WHERE D > 2022-01-01T00:00:00Z"), "SELECT Id FROM X WHERE D > 2022-01-01T00:00:00Z");
  assert.equal(q("SELECT Id FROM X WHERE A IN (:paid_orders.Id) AND Label = ':paid_orders.Id'", {paid_orders: results.r1}),
    "SELECT Id FROM X WHERE A IN ('1', '2') AND Label = ':paid_orders.Id'");
  assert.equal(q("SELECT Id FROM X WHERE Name = 'TODAY'"), "SELECT Id FROM X WHERE Name = 'TODAY'");
  assert.throws(() => q("SELECT Id FROM X WHERE D = LAST_N_DAYS:3"), /LAST_N_DAYS:3 depends on the server clock/);
  assert.throws(() => q("SELECT Id FROM X WHERE Id IN :r1"), /Name one field/);
  assert.throws(() => q("SELECT Id FROM X WHERE Id IN :r3"), /empty/);
  assert.throws(() => q("SELECT Id FROM X WHERE Id IN :r1", { r1: Array.from({ length: 501 }, (_, i) => `${i}`) }), /subquery/);
});

test("previews keep whole items and say what is missing", () => {
  const articles = Array.from({ length: 9 }, (_, i) => ({ Title: `T${i}`, Content: "x".repeat(5000) }));
  const p = JSON.parse(preview("r1", articles));
  assert.deepEqual([p.total, p.items.length, p.more_titles.length], [9, 3, 6]);
  assert.match(p.note, /Showing 3 of 9/);
  assert.match(JSON.parse(preview("r1", [{ Body: "x".repeat(20000) }])).items[0].Body, /\[20000 chars\]$/);
  assert.match(JSON.parse(preview("r1", [])).note, /Nothing matched/);
  assert.equal(preview("r1", { a: 1, b: 3, c: 2 }), '{"result":"r1","value":{"b":3,"c":2,"a":1},"order":"highest first"}');
  assert.deepEqual(JSON.parse(preview("r1", "2023-05-02T00:00:00Z")), { result: "r1", value: "2023-05-02T00:00:00Z" });
});
