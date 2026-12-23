import { test } from "node:test";
import assert from "node:assert/strict";
import { ResultStore } from "../src/agent/tools/store.js";
import { executeStep } from "../src/agent/tools/datasets.js";
import { coreDefinitions } from "../src/agent/tools/core.js";
import type { CrmEnv } from "../src/sandbox/crm/environment.js";

for (const mode of ["memory", "pg"]) {
  const url = mode === "pg" ? process.env.TEST_QUEUE_DATABASE_URL : undefined;
  test("dataset isolation, expiry and deletion: " + mode, { skip: mode === "pg" && !url }, async (t) => {
    const store = await new ResultStore(url).init();
    const thread = crypto.randomUUID();
    t.after(async () => {
      await store.deleteThread(thread);
      await store.close();
    });
    const ref = await store.put(thread, [{ Amount: 45 }]);
    assert.deepEqual(await store.get(thread, ref), [{ Amount: 45 }]);
    await assert.rejects(store.get("other", ref), /expired/);
    await store.deleteThread(thread);
    await assert.rejects(store.get(thread, ref), /expired/);
    const old = new ResultStore(url, -100);
    t.after(() => old.close());
    const expired = await old.put(thread, [1]);
    await old.sweep();
    await assert.rejects(old.get(thread, { ...expired, expires: Date.now() + 10000 }), /expired/);
  });
}
test("parallel queries require explicit selection and checkpoint references exclude rows", async () => {
  const ctx = {
    thread: "test",
    store: new ResultStore(),
    env: { tool: async () => ({ value: [{ Name: "ExampleCo" }] }) } as unknown as CrmEnv,
  };
  const core = {
    catalog: { objects: [], first: "", last: "" },
    tools: coreDefinitions(
      [{ type: "function", function: { name: "issue_soql_query", description: "", parameters: {} } }],
      true,
    ),
  };
  const query = { name: "issue_soql_query", arguments: '{"query":"SELECT Name FROM Account"}', id: "a" };
  const a = await executeStep(ctx, core, [query, { ...query, id: "b" }], 1, {}, null);
  assert.equal(a.next, null);
  assert.doesNotMatch(JSON.stringify(a.refs), /ExampleCo/);
  const inspect = { id: "c", name: "inspect_result", arguments: "{}" };
  const b = await executeStep(
    ctx,
    core,
    [inspect, { ...inspect, id: "d", arguments: '{"source":"r2"}' }],
    3,
    a.refs,
    a.next,
  );
  assert.match(b.outputs[0].text, /unambiguous/);
  assert.equal(b.outputs[1].ok, true);
  assert.deepEqual(b.outputs[1].lineage?.inputs, ["r2"]);
});
