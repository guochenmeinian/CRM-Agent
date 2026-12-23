import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGENT_ROOT, REPO_ROOT } from "../src/config.js";
import { MemorySaver } from "@langchain/langgraph";
import { parseAction, parseAnswer } from "../src/agent/actions.js";
import { makeRunner } from "../src/agent/runner.js";
import { CORE, BASELINE, type Harness, type HarnessResult } from "../src/harness/types.js";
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
  existsSync(process.env.CRM_PYTHON || join(REPO_ROOT, "data", ".react", "bin", "python"));

const MODEL: ModelOption = {
  id: "fake-agent-model",
  provider: "main",
  baseUrl: "http://127.0.0.1:9/v1",
  apiKey: "k",
  price: null,
};

type Reply = { content: string; tools?: Array<[name: string, args: unknown]>; prompt?: number; output?: number; cached?: number };
interface Scenario {
  instruction?: string;
  harness?: Harness;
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
  choices?: unknown[];
}

async function runOurs(sc: Scenario, scenarioFile: string, ctx: Ctx = {}): Promise<HarnessResult> {
  const replies = [...sc.agent];
  const chat: ChatFn = async ({ messages, tools, toolChoice }) => {
    ctx.seen?.push(messages);
    ctx.choices?.push(tools && toolChoice);
    const r = replies.shift();
    if (!r) throw new Error("agent script exhausted");
    const prompt = r.prompt ?? 11;
    const output = r.output ?? 3;
    const toolCalls = r.tools?.map(([name, args], i) => ({
      id: `call_${replies.length}_${i}`, type: "function" as const, function: { name, arguments: JSON.stringify(args) },
    }));
    return { content: r.content, ...(toolCalls && { toolCalls }), usage: { prompt, output, cache_read: r.cached ?? 0, total: prompt + output } };
  };
  const runner = makeRunner({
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
      harness: sc.harness ?? BASELINE,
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

test("baseline: full query output, no local tools", { skip }, async (t) => {
  const r = await episode(t, {
    idx: 0,
    split: "b2b",
    records: { "FROM Lead": Array.from({ length: 24 }, (_, i) => ({ Id: i, Amount: i + 1 })) },
    agent: [
      "no action",
      "<execute>SELECT Id, Amount FROM Lead</execute>",
      "<respond>Authority</respond>",
    ].map((content) => ({ content })),
    extract: ['{"extracted_answers": ["Authority"]}'],
  });
  assert.deepEqual(r.calls.map((c) => c.tool), ["SOQL"]);
  assert.ok(r.traj.some((m) => m.content.startsWith("Invalid output format!")));
  const output = r.traj.find((m) => m.content.startsWith("Salesforce instance output:"))!.content;
  assert.match(output, /'Amount': 24/); // all 24 rows, as upstream str(list)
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

const agentSkip = skip || (existsSync(join(CRM_DIR, "b2b_catalog.json")) ? false : "needs make crm-index");

test("parseAnswer drops the check and keeps the answer", () => {
  assert.equal(parseAnswer("<check>a > b</check>\n<answer>None</answer>")?.content, "None");
  assert.equal(parseAnswer("<check>x</check> plain")?.content, "plain");
  assert.equal(parseAnswer("plain")?.content, "plain");
  assert.equal(parseAnswer("<check>only a check</check>"), null);
});

test("LangGraph: custom tools in parallel, results by id, SOQL binding, recoverable errors, forced last answer", { skip: agentSkip }, async (t) => {
  const seen: Message[][] = [];
  const choices: unknown[] = [];
  const r = await episode(t, {
    idx: 0, split: "b2b", harness: CORE, maxTurns: 4,
    records: { "FROM Case": [{ OwnerId: "A" }], "FROM OrderItem": [{ Total: 40 }] },
    agent: [
      { content: "", tools: [["issue_soql_query", { query: "SELECT OwnerId FROM Case" }], ["list_objects", {}]] },
      { content: "", tools: [["inspect_result", { source: "r1" }]] },
      { content: "", tools: [
        ["issue_soql_query", { query: "SELECT SUM(TotalPrice) Total FROM OrderItem WHERE Order.OwnerId IN :r1.OwnerId" }],
        ["issue_soql_query", { query: "SELECT Id FROM Lead WHERE BAD = 1" }],
        ["issue_soql_query", { query: "SELECT Id FROM Order WHERE EffectiveDate = LAST_N_MONTHS:5" }],
        ["inspect_result", { source: "r9" }],
        ["get_cases", {}],
      ] },
      { content: "<check>ok</check><answer>Authority</answer>" },
    ],
    extract: ['{"extracted_answers": ["Authority"]}'],
  }, { seen, choices });
  assert.equal(r.error, "");
  assert.equal(r.answer, "Authority");
  assert.equal(r.reward, 1);
  assert.deepEqual(r.calls.map((c) => c.ok), [true, true, true, true, false, false, false, false]);
  assert.match(String(r.calls[3].args.query), /OwnerId IN \('A'\)$/);
  assert.match(r.calls[4].result, /MALFORMED_QUERY/);
  assert.match(r.calls[5].result, /explicit dates/);
  assert.match(r.calls[6].result, /no result r9/);
  assert.match(r.calls[7].result, /Tool unavailable/);
  assert.deepEqual(choices, ["auto", "auto", "auto", "none"]);
  // Every tool call is answered by a tool message with the same id.
  const last = seen.at(-1)!;
  assert.deepEqual(last.filter((m) => m.role === "tool").map((m) => m.tool_call_id), last.flatMap((m) => m.tool_calls?.map((c) => c.id) ?? []));
});

test("agent: a follow-up turn can use saved results", { skip: agentSkip }, async (t) => {
  const checkpointer = new MemorySaver();
  const base = { idx: 0, split: "b2b" as const, harness: CORE, thread: "agent-thread" };
  await episode(t, { ...base, instruction: "Orders?", records: { "FROM Order": [{ Id: "801" }] }, agent: [
    { content: "", tools: [["issue_soql_query", { query: "SELECT Id FROM Order" }]] }, { content: "<answer>1</answer>" },
  ] }, { checkpointer });
  const next = await episode(t, { ...base, instruction: "Its lines?", agent: [
    { content: "", tools: [["issue_soql_query", { query: "SELECT Id FROM OrderItem WHERE OrderId IN :r1.Id" }]] }, { content: "<answer>1</answer>" },
  ] }, { checkpointer });
  assert.equal(next.calls[0].args.query, "SELECT Id FROM OrderItem WHERE OrderId IN ('801')");
  assert.match(next.calls[0].result, /"result":"r2"/);
});

test("Core: Salesforce query → grouped revenue → chart with source", { skip: agentSkip }, async t => {
  const r = await episode(t, {
    idx:0, split:"b2b", harness:"crm-core", maxTurns:5, instruction:"Chart order totals by country.",
    records:{"FROM Order":[{BillingCountry:"UK",TotalAmount:140},{BillingCountry:"UK",TotalAmount:80},{BillingCountry:"US",TotalAmount:300}]},
    agent:[
      {content:"",tools:[["issue_soql_query",{query:"SELECT BillingCountry, TotalAmount FROM Order"}]]},
      {content:"",tools:[["compute",{group_by:["BillingCountry"],metrics:[{name:"revenue",op:"sum",field:"TotalAmount"}]}]]},
      {content:"",tools:[["chart",{title:"Revenue",label:"BillingCountry",value:"revenue",kind:"bar",unit:"USD"}]]},
      {content:"<answer>UK 220, US 300</answer>"},
    ],
  });
  for (const call of r.calls) assert.ok(call.ok,call.result);
  const chart = JSON.parse(r.calls[2].result).value;
  assert.deepEqual(r.calls.map(c => c.lineage?.inputs), [[],["r1"],["r2"]]);
  assert.equal(chart.source,"r2");
  assert.deepEqual(chart.points,[{label:"UK",value:220},{label:"US",value:300}]);
});
