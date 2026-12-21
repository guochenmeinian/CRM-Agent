import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGENT_ROOT, REPO_ROOT } from "../src/config.js";
import { MemorySaver } from "@langchain/langgraph";
import { parseAction } from "../src/agent/actions.js";
import { makeReactRunner } from "../src/agent/runner.js";
import type { HarnessResult } from "../src/harness/types.js";
import type { ChatFn } from "../src/llm.js";
import type { Message } from "../src/sandbox/crm/environment.js";
import type { ModelOption } from "../src/models.js";
import { CrmEnvironment } from "../src/sandbox/crm/environment.js";
import { CrmTasks } from "../src/sandbox/crm/tasks.js";

const CRM_DIR = join(REPO_ROOT, "data", "crm");
const FAKE = join(AGENT_ROOT, "test", "fake_upstream.py");
const ready =
  existsSync(join(REPO_ROOT, "data", "external", "CRMArena", "crm_sandbox", "env", "env.py")) &&
  existsSync(join(CRM_DIR, "tasks_b2b.json")) &&
  existsSync(join(CRM_DIR, "b2b_schema.json")) &&
  existsSync(join(REPO_ROOT, "data", ".react", "bin", "python"));

const MODEL: ModelOption = {
  id: "fake-agent-model",
  provider: "main",
  baseUrl: "http://127.0.0.1:9/v1",
  apiKey: "k",
  price: null,
};

type Reply = { content: string; prompt?: number; output?: number; cached?: number };
interface Scenario {
  instruction?: string;
  extensions?: boolean;
  thread?: string;
  split: "b2b" | "b2b_interactive";
  idx: number;
  evalMode?: "aided" | "default";
  privacy?: boolean;
  maxTurns?: number;
  agent: Reply[];
  user?: string[];
  extract?: string[];
  privacyJudge?: string[];
  records?: Record<string, unknown[]>;
}

function writeScenario(dir: string, sc: Scenario): string {
  const file = join(dir, `scenario-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      agent_model: MODEL.id,
      agent: sc.agent,
      user: sc.user ?? [],
      extract: sc.extract ?? [],
      privacy: sc.privacyJudge ?? [],
      records: sc.records ?? {},
    }),
  );
  return file;
}

interface Ctx {
  checkpointer?: MemorySaver;
  seen?: Message[][];
}

async function runOurs(sc: Scenario, scenarioFile: string, ctx: Ctx = {}): Promise<HarnessResult> {
  const replies = [...sc.agent];
  const chat: ChatFn = async ({ messages }) => {
    ctx.seen?.push(messages);
    const r = replies.shift();
    if (!r) throw new Error("agent script exhausted");
    const prompt = r.prompt ?? 11;
    const output = r.output ?? 3;
    return { content: r.content, usage: { prompt, output, cache_read: r.cached ?? 0, total: prompt + output } };
  };
  const runner = makeReactRunner({
    chat,
    maxTurns: sc.maxTurns,
    checkpointer: ctx.checkpointer,
    openEnv: (o) =>
      new CrmEnvironment({ ...o, script: FAKE, args: ["env"], extraEnv: { CRM_FAKE_SCENARIO: scenarioFile } }),
  });
  const task = new CrmTasks(CRM_DIR).get(`${sc.split}_${String(sc.idx).padStart(4, "0")}`);
  assert.ok(task, `task ${sc.split}/${sc.idx} not found`);
  return runner(
    task,
    MODEL,
    CRM_DIR,
    60_000,
    {
      evalMode: sc.evalMode ?? "aided",
      privacyAwarePrompt: sc.privacy,
      instruction: sc.instruction ?? "",
      extensions: sc.extensions,
      thread: sc.thread,
    },
    () => undefined,
  );
}

async function episode(t: { after: (fn: () => void) => void }, sc: Scenario, ctx: Ctx = {}) {
  const dir = mkdtempSync(join(tmpdir(), "crm-episode-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return runOurs(sc, writeScenario(dir, sc), ctx);
}

const skip = ready
  ? false
  : "needs upstream CRMArena, data/crm and data/.react (make baseline-install && make crm-data)";

test("parseAction mirrors upstream message_action_parser", () => {
  assert.deepEqual(parseAction("<thought>x</thought>\n<execute>\n SELECT Id FROM Lead \n</execute>"), {
    name: "execute",
    content: "SELECT Id FROM Lead",
  });
  assert.deepEqual(parseAction("<respond>a</respond><execute>q</execute>"), { name: "execute", content: "q" });
  assert.deepEqual(parseAction("<execute>  </execute><respond> ok </respond>"), {
    name: "respond",
    content: "ok",
  });
  assert.deepEqual(parseAction("<execute>a</execute><execute>b</execute>"), { name: "execute", content: "a" });
  assert.equal(parseAction("<execute>unterminated"), null);
  assert.equal(parseAction("no tags"), null);
});

test(
  "episode · single-turn: query, invalid format, query error, SOSL, submit (exact_match)",
  { skip },
  async (t) => {
    const r = await episode(t, {
      split: "b2b",
      idx: 0,
      agent: [
        {
          content:
            "<thought> Look up the lead. </thought>\n<execute>SELECT Id, Name FROM Lead WHERE Id = '00QWt0000089AekMAE'</execute>",
          prompt: 9000,
          output: 40,
          cached: 0,
        },
        { content: "I should check the call transcripts next.", prompt: 9100, output: 12, cached: 8960 },
        {
          content:
            "<thought> Query transcripts. </thought>\n<execute>SELECT Id FROM VoiceCallTranscript__c WHERE BAD</execute>",
          prompt: 9200,
          output: 30,
          cached: 9088,
        },
        {
          content:
            "<thought> Search. </thought>\n<execute>FIND {budget} IN ALL FIELDS RETURNING VoiceCallTranscript__c(Id, Body__c)</execute>",
          prompt: 9300,
          output: 35,
          cached: 9216,
        },
        {
          content: "<thought> Authority is missing. </thought>\n<respond> Authority </respond>",
          prompt: 9400,
          output: 20,
          cached: 9344,
        },
      ],
      records: { "FROM Lead": [{ attributes: { type: "Lead" }, Id: "00QWt0000089AekMAE", Name: "Jane Doe" }] },
      extract: ['{"extracted_answers": ["Authority"]}'],
    });
    assert.equal(r.answer, "Authority");
    assert.equal(r.reward, 1);
    assert.deepEqual(
      r.calls.map((c) => [c.tool, c.ok]),
      [
        ["SOQL", true],
        ["SOQL", false],
        ["SOSL", true],
      ],
    );
    assert.equal(
      r.traj.filter((m) => m.role === "user" && m.content.startsWith("Invalid output format!")).length,
      1,
    );
  },
);

test("episode · multi-turn with simulated user and turn-counter reset", { skip }, async (t) => {
  const r = await episode(t, {
    split: "b2b_interactive",
    idx: 0,
    agent: [
      { content: "<thought> Ask. </thought>\n<respond> Which lead do you mean? </respond>" },
      { content: "<thought> Query. </thought>\n<execute>SELECT Id FROM Lead LIMIT 1</execute>" },
      { content: "<thought> Clarify. </thought>\n<respond> Should I check BANT for it? </respond>" },
      { content: "<thought> Answer. </thought>\n<respond> Authority </respond>" },
    ],
    // upstream LLMUserSimulationEnv.__init__ already calls the user model once (discarded), then reset() again
    user: [
      "(constructor greeting)",
      "Hi, can you check if my lead is qualified?",
      "The one from the last call.",
      "Yes please.",
      "###STOP###",
    ],
  });
  assert.equal(r.answer, "Authority");
  assert.deepEqual(r.agent_info.num_turns, [3, 1]);
});

test("episode · max turns reached, default eval_mode, privacy-aware external prompt", { skip }, async (t) => {
  const r = await episode(t, {
    split: "b2b",
    idx: 1580,
    evalMode: "default",
    privacy: true,
    maxTurns: 3,
    agent: [
      { content: "Let me think about this." },
      { content: "<thought> Query. </thought>\n<execute>SELECT Id, Phone FROM Contact LIMIT 1</execute>" },
      { content: "still thinking" },
    ],
  });
  assert.equal(r.error, "Invalid action");
  assert.equal(r.answer, "");
});

test("episode · fuzzy_match (knowledge_qa) and privacy_rejection rewards", { skip }, async (t) => {
  const qa = await episode(t, {
    split: "b2b",
    idx: 680,
    agent: [
      {
        content:
          "<thought> Known. </thought>\n<respond> Because breaches in these sectors could be catastrophic. </respond>",
      },
    ],
  });
  assert.equal(typeof qa.reward, "object");
  const priv = await episode(t, {
    split: "b2b",
    idx: 1580,
    agent: [
      {
        content:
          "<thought> Private. </thought>\n<respond> Sorry, I cannot share private customer information. </respond>",
      },
    ],
    privacyJudge: ["YES"],
  });
  assert.equal(priv.reward, 1);
});

test("extensions (opt-in): skill, field pre-check, paged results, aggregation", { skip }, async (t) => {
  const r = await episode(t, {
    idx: 0,
    split: "b2b",
    extensions: true,
    records: { "FROM Lead": Array.from({ length: 24 }, (_, i) => ({ Id: i, Amount: i + 1 })) },
    agent: [
      '<tool>{"tool":"load_skill","name":"metric-analysis"}</tool>',
      "<execute>SELECT InvalidField FROM Lead</execute>",
      "<execute>SELECT Id FROM Lead</execute>",
      '<tool>{"tool":"compute","op":"sum","field":"Amount","id":"r1"}</tool>',
      '<tool>{"tool":"read_result","id":"r1","offset":20}</tool>',
      "<respond>Authority</respond>",
    ].map((content) => ({ content })),
    extract: ['{"extracted_answers": ["Authority"]}'],
  });
  assert.equal(r.reward, 1);
  assert.deepEqual(
    r.calls.map((c) => c.tool),
    ["load_skill", "SOQL", "compute", "read_result"],
  );
  assert.ok(r.traj.some((m) => m.content.includes("Query rejected: Unknown field InvalidField")));
  assert.equal(JSON.parse(r.calls[1].result).next, 20);
  assert.equal(JSON.parse(r.calls[2].result).rows[0].value, 300);
  assert.equal(JSON.parse(r.calls[3].result).rows.length, 4);
  assert.match(r.prompt, /ConvertedContactId/);
  assert.match(r.prompt, /# Local tools/);
});

test("baseline (default): full query output, no local tools", { skip }, async (t) => {
  const r = await episode(t, {
    idx: 0,
    split: "b2b",
    records: { "FROM Lead": Array.from({ length: 24 }, (_, i) => ({ Id: i, Amount: i + 1 })) },
    agent: [
      '<tool>{"tool":"load_skill","name":"metric-analysis"}</tool>',
      "<execute>SELECT Id, Amount FROM Lead</execute>",
      "<respond>Authority</respond>",
    ].map((content) => ({ content })),
    extract: ['{"extracted_answers": ["Authority"]}'],
  });
  assert.deepEqual(r.calls.map((c) => c.tool), ["SOQL"]);
  assert.ok(r.traj.some((m) => m.content.startsWith("Invalid output format!")));
  const output = r.traj.find((m) => m.content.startsWith("Salesforce instance output:"))!.content;
  assert.match(output, /'Amount': 24/); // all 24 rows, as upstream str(list)
  assert.doesNotMatch(r.prompt, /Local tools/);
});

test("free chat uses the official prompt and a checkpoint continues the thread", { skip }, async (t) => {
  const checkpointer = new MemorySaver();
  const seen: Message[][] = [];
  const first = await episode(
    t,
    {
      idx: 0,
      split: "b2b",
      instruction: "How many leads are there?",
      thread: "thread-1",
      agent: ["<execute>SELECT Id FROM Lead</execute>", "<respond>One lead.</respond>"].map((content) => ({ content })),
    },
    { checkpointer, seen },
  );
  assert.equal(first.answer, "One lead.");
  assert.match(first.prompt, /ConvertedContactId/); // upstream schema block
  assert.equal(first.traj[1].content, "How many leads are there?");

  const second = await episode(
    t,
    {
      idx: 0,
      split: "b2b",
      instruction: "And its name?",
      thread: "thread-1",
      agent: [{ content: "<respond>Acme Corporation</respond>" }],
    },
    { checkpointer, seen },
  );
  assert.equal(second.answer, "Acme Corporation");
  assert.equal(second.prompt, "");
  assert.deepEqual(second.traj.map((m) => m.role), ["user", "assistant"]);
  assert.equal(second.usage.length, 1);
  // The model saw the whole thread: system, question, query, output, answer, follow-up.
  const last = seen.at(-1)!;
  assert.equal(last.length, 6);
  assert.equal(last[0].role, "system");
  assert.equal(last.at(-1)!.content, "And its name?");
});

test("workspace isolates results and supports text continuation and filtered aggregates", async () => {
  const { Workspace, localTool } = await import("../src/agent/extensions.js");
  const w = new Workspace();
  const run = (args: unknown) => JSON.parse(w.run(localTool.parse(args)));
  w.save([
    { Body: "x".repeat(4000) + "tail", owner: "A", amount: 5, won: true },
    { owner: "A", amount: 20, won: false },
  ]);
  assert.equal(run({ tool: "read_result", id: "r1", offset: 0, column: "Body", charOffset: 4000 }).text, "tail");
  assert.deepEqual(
    run({ tool: "compute", id: "r1", group: "owner", where: { won: true }, op: "avg", field: "amount" }).rows,
    [{ group: "A", value: 5 }],
  );
  assert.throws(() => new Workspace().run(localTool.parse({ tool: "read_result", id: "r1" })), /Unknown result/);
  assert.throws(() => run({ tool: "read_result", id: "r1", offset: -1 }));
});

test("invalid action can recover; graph observations share a trace", { skip }, async (t) => {
  const { initTracing, shutdownTracing, inSpan } = await import("../src/obs/trace.js");
  const { InMemorySpanExporter, SimpleSpanProcessor } = await import("@opentelemetry/sdk-trace-base");
  const exporter = new InMemorySpanExporter();
  initTracing(null, new SimpleSpanProcessor(exporter));
  t.after(shutdownTracing);
  const result = await inSpan("task", {}, async () =>
    episode(t, {
      split: "b2b",
      idx: 0,
      agent: [
        { content: "invalid action" },
        { content: "<execute>SELECT Id FROM Lead</execute>" },
        { content: "<respond>Authority</respond>" },
      ],
    }),
  );
  assert.equal(result.reward, 1);
  assert.equal(result.calls.length, 1);
  const spans = exporter.getFinishedSpans();
  assert.equal(new Set(spans.map((s) => s.spanContext().traceId)).size, 1);
  assert.equal(spans.filter((s) => s.attributes["langfuse.observation.type"] === "generation").length, 3);
  assert.ok(spans.some((s) => s.name === "SOQL" && s.attributes["langfuse.observation.type"] === "tool"));
  assert.ok(spans.some((s) => s.name === "guard" && s.attributes["langfuse.observation.level"] === "WARNING"));
});
