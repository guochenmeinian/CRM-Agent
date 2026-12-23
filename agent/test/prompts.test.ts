/**
 * agent/prompts/*.md must render the exact text the pinned upstream ChatAgent builds, for every prompt variant.
 * The bridge runs real upstream code (Salesforce and LLM faked) and returns its rendering as `upstream`.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGENT_ROOT, REPO_ROOT } from "../src/config.js";
import { agentMessages, INVALID_ACTION, openingMessages, pyFormat, timeText } from "../src/agent/prompts.js";
import { CrmEnvironment } from "../src/sandbox/crm/environment.js";
import { CrmTasks } from "../src/sandbox/crm/tasks.js";

const CRM_DIR = join(REPO_ROOT, "data", "crm");
const skip = existsSync(join(REPO_ROOT, "data", "external", "CRMArena", "crm_sandbox", "env", "env.py")) &&
  existsSync(process.env.CRM_PYTHON || join(REPO_ROOT, "data", ".react", "bin", "python")) && existsSync(join(CRM_DIR, "tasks_b2c.json"))
  ? false
  : "needs upstream CRMArena, data/crm and data/.react";

test("pyFormat follows str.format: escaped braces, one pass", () => {
  assert.equal(pyFormat("FIND {{x}} {a} {b}", { a: "{b}", b: "1" }), "FIND {x} {b} 1");
  assert.throws(() => pyFormat("{missing}", {}), /Missing prompt field/);
});

test("agent prompt: catalog, date, audience, no leftover placeholders", () => {
  const catalog = { first: "2020-01-01", last: "2024-10-01", objects: [{ object: "Order", prefix: "801", fields: {
    Id: { type: "id", filterable: true, description: "Record Id" },
    OwnerId: { type: "reference", filterable: true, description: "Owner", references: ["User"], relationship: "Owner" },
  } }] };
  const opening = {
    schema: "", query: " Q ", metadata: { required: "## Today's date: 2022-06-25", optional: "OPT" }, interactive: false,
    agentType: "external", privacyAware: false, evalMode: "aided", model: "m", catalog, free: false,
  };
  const [system, user] = agentMessages(opening as never);
  const objects = [
    { ...catalog.objects[0], searchable: false },
    { object: "Product2", fields: {}, searchable: true },
    { object: "Case", fields: {} },
  ];
  const core = { ...opening, core: true, catalog: { ...catalog, objects } };
  const piPrompt = agentMessages({ ...core, pi: true } as never)[0].content;
  assert.ok(piPrompt.includes("Available objects: Order (SOQL only), Product2, Case\n"));
  assert.doesNotMatch(agentMessages(core as never)[0].content, /SOQL only/);
  assert.doesNotMatch(system.content, /The org holds records/);
  assert.match(agentMessages({ ...opening, free: true } as never)[0].content, /records from 2020-01-01 to 2024-10-01/);
  assert.match(system.content, /Today is 2022-06-25 \(2022-06-25T00:00:00Z\)\./);
  assert.match(system.content, /- OwnerId \(reference → User via Owner\): Owner/);
  assert.match(system.content, /not an employee/);
  assert.match(system.content, /OPT/);
  assert.doesNotMatch(system.content, /\{\{/);
  assert.equal(user.content, "Q");
  assert.match(timeText({ required: "", optional: "" }, true, new Date("2026-01-02T03:00:00Z")), /Today is 2026-01-02/);
  assert.doesNotMatch(timeText({ required: "", optional: "" }, false), /Today is/);
});

test("baseline Markdown renders exactly what upstream ChatAgent renders", { skip }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "crm-prompts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scenario = join(dir, "scenario.json");
  writeFileSync(scenario, JSON.stringify({ agent_model: "none", user: Array(8).fill("Hi, I need help with a case.") }));
  const bank = new CrmTasks(CRM_DIR);
  const first = (split: string, task: string) => bank.list(split as never).find((x) => x.task === task)!;

  const cases = [
    { task: first("b2b", "handle_time"), privacy: false, model: "gpt-4o" }, // internal
    { task: first("b2c", "knowledge_qa"), privacy: false, model: "gpt-4o" }, // external
    { task: first("b2b", "private_customer_information"), privacy: true, model: "gpt-4o" }, // external, privacy
    { task: first("b2b_interactive", "case_routing"), privacy: false, model: "gpt-4o" },
    { task: first("b2c_interactive", "knowledge_qa"), privacy: false, model: "gpt-4o" },
    { task: first("b2b_interactive", "confidential_company_knowledge"), privacy: true, model: "gpt-4o" },
    { task: first("b2b", "handle_time"), privacy: false, model: "o1-mini", evalMode: "default" }, // no system role
    { task: first("b2b", "handle_time"), privacy: false, model: "gpt-4o", instruction: "List my open cases" }, // free chat
  ];
  for (const c of cases) {
    const env = new CrmEnvironment({ timeoutMs: 60_000, script: join(AGENT_ROOT, "test", "fake_upstream.py"), args: ["env"], extraEnv: { CRM_FAKE_SCENARIO: scenario } });
    try {
      const evalMode = c.evalMode ?? "aided";
      const ep = await env.open({
        dir: CRM_DIR, org_type: c.task.org_type, interactive: c.task.interactive, idx: c.task.idx, eval_mode: evalMode,
        privacy_aware_prompt: c.privacy, model: c.model, key: "k", base: "http://127.0.0.1:9/v1", instruction: c.instruction ?? "",
      });
      const ours = openingMessages({
        schema: ep.schema, query: ep.query, metadata: ep.metadata, interactive: ep.interactive,
        agentType: ep.agent_type, privacyAware: c.privacy, evalMode, model: c.model,
      });
      assert.deepEqual(ours, ep.upstream.messages, `${c.task.id} ${c.model}`);
      assert.equal(INVALID_ACTION, ep.upstream.rule);
    } finally {
      await env.close();
    }
  }
});
