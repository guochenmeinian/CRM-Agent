import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { invoke, actions, tasks } from "../src/crm.js";

test("demo: join, FTS and read-only enforcement", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "crm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "demo.sqlite");
  execFileSync("python3", ["crm.py", db, "build"]);
  const query = (sql: string) => invoke(db, "query_sql", sql);
  assert.deepEqual(
    await query(
      `SELECT c.Id FROM "Case" c JOIN Account a ON a.Id=c.AccountId WHERE a.Name='澄海物流' AND Priority='High'`,
    ),
    { rows: [{ Id: "C101" }], truncated: false },
  );
  for (const sql of [
    "UPDATE Account SET Name=1",
    "WITH x AS (SELECT 1) DELETE FROM Account",
    "SELECT 1; DROP TABLE Account",
    'ATTACH DATABASE ":memory:" AS extra',
  ]) {
    assert.ok(Object.hasOwn((await query(sql)) as object, "error"));
  }
  assert.deepEqual(await query("SELECT count(*) n FROM Account"), {
    rows: [{ n: 2 }],
    truncated: false,
  });
  assert.equal(
    ((await invoke(db, "search_docs", "断连")) as unknown[]).length,
    2,
  );
  assert.equal(
    ((await invoke(db, "search_docs", "C101")) as unknown[]).length,
    1,
  );
  const file = join(dir, "records.json");
  writeFileSync(
    file,
    JSON.stringify({ Lead: [{ Id: "L1", attributes: { type: "Lead" } }] }),
  );
  execFileSync("python3", ["crm.py", db, "build", file]);
  assert.deepEqual(await invoke(db, "inspect_schema", ""), { Lead: ["Id"] });
});

test("task preview strips answers and simulator context", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "crm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const item = { idx: 7, task: "case_routing", query: "Who?" };
  writeFileSync(
    join(dir, "tasks_b2b.json"),
    JSON.stringify([{ ...item, answer: ["hidden"], metadata: {} }]),
  );
  assert.deepEqual(tasks(dir, "single"), [item]);
  assert.deepEqual(tasks(dir, "interactive"), []);
});

test("agent receives evidence before final answer", async () => {
  let answer = "";
  const act = actions((text) => (answer = text));
  const ctx = { step: 1, call: async () => ({ ok: true, text: "C101" }) };
  assert.ok((await act("bad json", ctx)).next);
  assert.match(
    (await act('{"tool":"search_docs","input":"断连"}', ctx)).next!,
    /C101/,
  );
  assert.ok((await act('{"answer":"C101"}', ctx)).done);
  assert.equal(answer, "C101");
});
