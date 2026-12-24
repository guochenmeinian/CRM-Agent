import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AGENT_ROOT, REPO_ROOT } from "../src/config.js";
import { piDefinitions } from "../src/pi/tools.js";
import { PI } from "../src/harness/types.js";
import type { ModelOption } from "../src/models.js";
import { makeRunners } from "../src/harness/runners.js";
import { MemoryThreads, type ThreadStore } from "../src/pi/threads.js";
import { CrmEnvironment } from "../src/sandbox/crm/environment.js";
import { CrmTasks } from "../src/sandbox/crm/tasks.js";

const CRM_DIR = join(REPO_ROOT, "data", "crm");
const skip = [join(REPO_ROOT, "data/external/CRMArena/crm_sandbox/env/env.py"), join(CRM_DIR, "b2b_catalog.json"), process.env.CRM_PYTHON || join(REPO_ROOT, "data/.react/bin/python")]
  .every((f) => existsSync(f)) ? false : "needs make baseline-install, crm-data and crm-index";

type Reply = { finish?: "length"; status?: number; content?: string; tools?: Array<[name: string, args: unknown]> };
interface Scenario {
  split?: "b2b" | "b2b_interactive";
  replies: Reply[];
  records?: Record<string, unknown[]>;
  extract?: string[];
  user?: string[];
  instruction?: string;
  threads?: ThreadStore;
  maxTurns?: number;
  contextBudget?: number;
}

/** Runs the pi agent against an OpenAI-compatible server on localhost that plays the replies. */
async function run(t: TestContext, sc: Scenario) {
  const requests: any[] = [];
  const events: any[] = [];
  const replies = [...sc.replies];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push(JSON.parse(body));
    const r = replies.shift() ?? { status: 400 };
    if (r.status) return void res.writeHead(r.status, { "content-type": "application/json", "retry-after-ms": "1" }).end('{"error":{"message":"refused"}}');
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (d: unknown) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", ...(d as object) })}\n\n`);
    const n = requests.length;
    if (r.content) send({ choices: [{ index: 0, delta: { content: r.content } }] });
    r.tools?.forEach(([name, args], i) => send({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: `c${n}_${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }));
    send({ choices: [{ index: 0, delta: {}, finish_reason: r.finish ?? (r.tools ? "tool_calls" : "stop") }] });
    send({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14, prompt_tokens_details: { cached_tokens: 4 } } });
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(join(tmpdir(), "crm-pi-"));
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  const model: ModelOption = { id: "fake-agent-model", provider: "main", apiKey: "k", price: null, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
  const scenario = join(dir, "scenario.json");
  writeFileSync(scenario, JSON.stringify({ agent_model: model.id, extract: sc.extract ?? [], user: sc.user ?? [], records: sc.records ?? {} }));
  const runner = makeRunners({
    threads: sc.threads,
    contextBudget: sc.contextBudget,
    maxTurns: sc.maxTurns,
    openEnv: (o) => new CrmEnvironment({ ...o, script: join(AGENT_ROOT, "test", "fake_upstream.py"), args: ["env"], extraEnv: { CRM_FAKE_SCENARIO: scenario } }),
  });
  const result = await runner(new CrmTasks(CRM_DIR).get(`${sc.split ?? "b2b"}_0000`)!, model, CRM_DIR, 60_000,
    { harness: PI, instruction: sc.instruction, thread: sc.threads && "t1", stream: true }, (e) => events.push(e));
  return { result, requests, events };
}

function verifyToolset(request: any, chat: boolean) {
  const names = request.tools.map((tool: {function:{name:string}}) => tool.function.name);
  const expected = [
    "query_crm_soql", "search_crm_sosl", "describe_object", "load_skill", "analyze_datasets",
    ...(chat ? ["chart"] : []),
  ];
  assert.deepEqual(names.sort(),expected.sort());
  assert.doesNotMatch(request.messages[0].content, /<\/?(?:answer|check|tool)>/);
}

const EXTRACT = ['{"extracted_answers": ["Authority"]}'];
const ANSWER = { content: "Authority" };

test("pi: parallel tools, results by id, tool errors, retry and forced last answer", { skip }, async (t) => {
  const { result: r, requests, events } = await run(t, {
    maxTurns: 3,
    extract: EXTRACT,
    records: { "FROM Lead": [{ OwnerId: "A", Won: true }, { OwnerId: "A", Won: false }], "FROM Order": [{ Id: "801" }] },
    replies: [
      { status: 500 },
      { tools: [["query_crm_soql", { dataset:"leads", query: "SELECT OwnerId, Won FROM Lead" }], ["query_crm_soql", { dataset:"orders",query: "SELECT Id FROM Order" }]] },
      { tools: [
        ["analyze_datasets",{dataset:"counts",query:"SELECT OwnerId, count(*) n FROM leads GROUP BY OwnerId"}],
        ["query_crm_soql", { dataset:"lines",query: "SELECT Id FROM OrderItem WHERE OrderId IN :orders.Id" }],
        ["query_crm_soql", { dataset:"bad", query: "SELECT Id FROM Lead WHERE BAD = 1" }],
        ["analyze_datasets", {dataset:"bad_result",query:"SELECT * FROM missing"}],
        ["no_such_tool", {}],
      ] },
      ANSWER,
    ],
  });
  assert.equal(r.error, "");
  assert.equal(r.answer, "Authority");
  assert.equal(r.reward, 1);
  assert.deepEqual(r.calls.map((c) => [c.seq, c.turn, c.ok]), [[1, 1, true], [2, 1, true], [3, 2, true], [4, 2, true], [5, 2, false], [6, 2, false], [7, 2, false]]);
  assert.deepEqual(JSON.parse(r.calls[2].result), { result: "counts", total: 1, items: [{ OwnerId: "A", n: 2 }] });
  assert.match(String(r.calls[3].args.query), /IN :orders.Id$/);
  assert.match(r.calls[4].result, /MALFORMED_QUERY/);
  assert.deepEqual(requests.map((q) => q.tool_choice), ["auto", "auto", "auto", "none"]);
  verifyToolset(requests[0], false);
  assert.equal(requests[0].max_tokens, 2000);
  assert.equal(requests[0].temperature, 0);
  assert.equal(requests[0].messages[0].role, "system");
  const last = requests.at(-1).messages;
  assert.deepEqual(last.filter((m: any) => m.role === "tool").map((m: any) => m.tool_call_id), last.flatMap((m: any) => m.tool_calls?.map((c: any) => c.id) ?? []));
  assert.deepEqual(r.usage, Array(3).fill({ prompt: 11, cache_read: 4, output: 3 }));
  assert.deepEqual([...new Set(events.map((e) => e.type))], ["step_start", "step_end", "tool_start", "tool_end", "text"]);
});

test("pi: reminder after an empty answer, and stop at the turn budget", { skip }, async (t) => {
  const { result, requests } = await run(t, { extract: EXTRACT, replies: [{ content: "   " }, ANSWER] });
  assert.equal(result.reward, 1);
  assert.match(requests[1].messages.at(-1).content, /No complete reply/);
  const spent = await run(t, { maxTurns: 1, replies: [{ content: "  " }] });
  assert.equal(spent.result.error, "Empty response");
  assert.equal(spent.requests.length, 1);
});

test("pi: the simulated user's reply continues the episode", { skip }, async (t) => {
  const { result, requests } = await run(t, {
    split: "b2b_interactive", extract: EXTRACT,
    // Upstream asks the user model once in its constructor and drops that reply.
    user: ["(dropped)", "Is my lead qualified?", "The one from the last call.", "###STOP###"],
    replies: [{ content: "Which one?" }, ANSWER],
  });
  assert.equal(requests[1].messages.at(-1).content, "The one from the last call.");
  assert.equal(result.answer, "Authority");
  assert.deepEqual(result.agent_info.num_turns, [2, 2]);
});

test("pi: a follow-up continues the saved conversation and its results", { skip }, async (t) => {
  const threads = new MemoryThreads();
  await run(t, { threads, instruction: "Orders?", records: { "FROM Order": [{ Id: "801" }] }, replies: [{ tools: [["query_crm_soql", { dataset:"orders",query: "SELECT Id FROM Order" }]] }, ANSWER] });
  const next = await run(t, { threads, instruction: "Its lines?", records:{"OrderId IN ('801')":[{Id:"line_801"}]}, replies: [{ tools: [["query_crm_soql", { dataset:"lines",query: "SELECT Id FROM OrderItem WHERE OrderId IN :orders.Id" }]] }, ANSWER] });
  assert.match(String(next.result.calls[0].args.query), /IN :orders.Id$/);
  assert.match(next.result.calls[0].result, /line_801/);
  verifyToolset(next.requests[0], true);
  assert.deepEqual(next.requests[0].messages.map((m: any) => m.role), ["system", "user", "assistant", "tool", "assistant", "user"]);
  assert.equal(next.result.traj[0].content, "Its lines?");
  assert.equal(next.result.prompt, "");
});

test("pi: a refused model call ends the run with its message", { skip }, async (t) => {
  await assert.rejects(run(t, { replies: [{ status: 400 }] }), /refused/);
});

test("pi: named dataset, chart lineage and reference-only conversation state", { skip }, async t => {
  const threads = new MemoryThreads();
  const {result,events,requests} = await run(t, {
    threads, instruction:"Chart order totals by country.", maxTurns:5,
    records:{"FROM Order":[{Country:"UK",Amount:140},{Country:"UK",Amount:80},{Country:"US",Amount:300}]},
    replies:[
      {tools:[["query_crm_soql",{dataset:"orders",query:"SELECT Country,Amount FROM Order"}]]},
      {tools:[["analyze_datasets",{dataset:"by_country",query:"SELECT Country,sum(Amount) sales FROM orders GROUP BY Country ORDER BY Country"}]]},
      {tools:[["chart",{source:"by_country",title:"Sales",kind:"bar",label:"Country",value:"sales",unit:"USD"}]]},
      {content:"UK 220, US 300"},
    ]
  });
  assert.equal(result.error,"");
  verifyToolset(requests[0], true);
  assert.deepEqual(result.calls.map(c=>c.lineage?.inputs),[[],["orders"],["by_country"]]);
  assert.deepEqual(JSON.parse(result.calls[2].result).value.points,[{label:"UK",value:220},{label:"US",value:300}]);
  assert.equal(events.filter(e=>e.type==="tool_end" && e.lineage).length,3);
  const state = await threads.load("t1");
  assert.equal(state?.results,undefined);
  assert.deepEqual(Object.keys(state!.datasets),["orders","by_country"]);
  assert.equal(state?.nextId,4);
});

test("pi: parallel queries reserve names and do not overwrite existing datasets", {skip}, async t => {
  const {result} = await run(t, {
    instruction:"Compare case activity with order totals.",maxTurns:5,
    records:{"FROM Case":[{Id:"500"}],"FROM Order":[{Amount:140},{Amount:80}]},
    replies:[
      {tools:[["query_crm_soql",{dataset:"cases",query:"SELECT Id FROM Case"}],["query_crm_soql",{dataset:"orders",query:"SELECT Amount FROM Order"}],["query_crm_soql",{dataset:"orders",query:"SELECT Id FROM Case"}]]},
      {tools:[["analyze_datasets",{dataset:"orders",query:"SELECT * FROM cases"}]]},
      {tools:[["analyze_datasets",{dataset:"totals",query:"SELECT sum(Amount) total FROM orders"}]]},
      {content:"One case, orders total 220."},
    ]
  });
  assert.match(result.calls[2].result,/already used/);
  assert.match(result.calls[3].result,/already used/);
  assert.deepEqual(result.calls[4].lineage?.inputs,["orders"]);
  assert.deepEqual(JSON.parse(result.calls[4].result).items,[{total:220}]);
});

test("pi: compacted model request preserves the transcript and supports rereading a row", {skip}, async t => {
  const threads = new MemoryThreads();
  const {requests,result,events} = await run(t, {
    threads, instruction:"Show me the last order.",contextBudget:1,maxTurns:6,
    records:{"FROM Order":Array.from({length:100},(_,i)=>({Id:"order-"+i,Amount:i*10}))},
    replies:[
      {tools:[["query_crm_soql",{dataset:"orders",query:"SELECT Id, Amount FROM Order"}]]},
      {tools:[["load_skill",{name:"sales"}]]},
      {tools:[["load_skill",{name:"sales"}]]},
      {content:"100 orders in orders. Need last by Amount."},
      {tools:[["analyze_datasets",{dataset:"last_order",query:"SELECT * FROM orders ORDER BY Amount DESC LIMIT 1"}]]},
      {content:"order-99"},
    ],
  });
  const stats = events.filter(e => e.type === "step_end").map(e => e.contextStep as {compacted:number;prompt:number;before:number;after:number});
  assert.deepEqual(result.agent_info.contextSteps, stats);
  assert.equal(stats.length, 5);
  assert.equal(stats[2].compacted,0);
  assert.equal(stats[3].compacted,1);
  assert.equal(stats[3].prompt,11);
  assert.ok(stats[3].before > stats[3].after);
  const firstTool = (step:number) => requests[step].messages.find((m:any)=>m.role==="tool");
  assert.match(firstTool(2).content,/order-99/);
  assert.equal(requests[3].tools,undefined);
  assert.equal(requests[3].messages[0].role, "system");
  assert.match(requests[3].messages[0].content, /Goal.*Evidence.*Progress.*Next/s);
  assert.match(requests[3].messages[0].content, /failed query is not an empty result/);
  assert.doesNotMatch(requests[4].messages[0].content, /Write a short handoff/);
  assert.match(requests[3].messages.at(-1).content,/order-99/);
  assert.match(requests[4].messages[1].content,/100 orders/);
  assert.doesNotMatch(JSON.stringify(requests[4]),/order-99/);
  assert.match(requests[5].messages.at(-1).content,/order-99/);
  assert.equal(result.usage.length,6);
  assert.ok((await threads.load("t1"))!.checkpoint);
  assert.match(JSON.stringify((await threads.load("t1"))!.messages),/order-0/);
  assert.match(result.calls[0].result,/order-0/);
});

test("pi: renamed CRM tools honor the bridge allowlist", () => {
  const available = [{ type: "function" as const, function: { name: "issue_sosl_query", description: "", parameters: {} } }];
  const names = piDefinitions(available, false).map(t => t.function.name);
  assert.ok(names.includes("search_crm_sosl"));
  assert.ok(!names.includes("query_crm_soql"));
  assert.ok(!names.includes("issue_sosl_query"));
});

test("pi: SOSL search reaches the original connector via native tool calls", {skip}, async t => {
  const {result, requests} = await run(t, {
    instruction: "Find Vision products", records: {"FIND {Vision}": [{Name:"Vision Pro"}]},
    replies: [{tools: [["search_crm_sosl",{dataset:"products",query:"FIND {Vision} IN ALL FIELDS RETURNING Product2(Id, Name)"}]]}, ANSWER],
  });
  assert.match(result.calls[0].result, /Vision Pro/);
  assert.equal(requests[1].messages.at(-2).tool_calls[0].function.name, "search_crm_sosl");
  assert.equal(requests[1].messages.at(-1).role, "tool");
});

test("pi: truncated text is never submitted, even at the step limit", { skip }, async t => {
  const cut: Reply = {content:"Partial total: 1", finish:"length"};
  const retry = await run(t, {instruction:"Sales?", replies:[cut, {content:"Total: 120 USD"}]});
  assert.match(retry.requests[1].messages.at(-1).content, /cut off/);
  assert.equal(retry.result.answer, "Total: 120 USD");
  const spent = await run(t, {instruction:"Sales?", maxTurns:1, replies:[cut]});
  assert.equal(spent.result.answer, "");
  assert.equal(spent.result.error, "Truncated response");
  assert.equal(spent.requests.length, 1);
});

test("pi: the last call says so, and a tool call written as text is never submitted", { skip }, async t => {
  const leak: Reply = {content:'<｜DSML｜ calls>\n<｜DSML｜ invoke name="query_crm_soql">\n</｜DSML｜ invoke>\n</｜DSML｜ calls>'};
  const query: Reply = {tools:[["query_crm_soql",{dataset:"orders",query:"SELECT Id FROM Order"}]]};
  const records = {"FROM Order":[{Id:"801"}]};
  const last = await run(t, {maxTurns:2, extract:EXTRACT, records, replies:[query, ANSWER]});
  assert.doesNotMatch(JSON.stringify(last.requests[0].messages), /No tool calls are left/);
  assert.match(last.requests[1].messages.at(-1).content, /No tool calls are left/);
  assert.doesNotMatch(JSON.stringify(last.result.traj), /No tool calls are left/);
  const spent = await run(t, {maxTurns:2, extract:EXTRACT, records, replies:[query, leak]});
  assert.equal(spent.result.answer, "");
  assert.equal(spent.result.error, "Tool call written as text");
  const early = await run(t, {maxTurns:3, extract:EXTRACT, replies:[leak, ANSWER]});
  assert.match(early.requests[1].messages.at(-1).content, /did not run/);
  assert.equal(early.result.answer, "Authority");
});

test("pi: prompt once for a missing comparison before accepting an ID", {skip}, async t => {
  const first = "005000000000001", second = "005000000000002";
  const {result,requests} = await run(t, {
    instruction:"Choose one owner by case count then order count. ID only.",maxTurns:5,
    records:{"FROM Case":[{OwnerId:first,n:1},{OwnerId:second,n:1}], "FROM Order":[{OwnerId:second,n:2}]},
    replies:[
      {tools:[["query_crm_soql",{dataset:"cases",query:"SELECT OwnerId,COUNT(Id) n FROM Case GROUP BY OwnerId"}],
              ["query_crm_soql",{dataset:"orders",query:"SELECT OwnerId,COUNT(Id) n FROM Order GROUP BY OwnerId"}]]},
      {content:first},
      {tools:[["analyze_datasets",{dataset:"ranked",query:"SELECT OwnerId FROM cases c LEFT JOIN orders o USING(OwnerId) ORDER BY c.n DESC, coalesce(o.n,0) DESC"}]]},
      {content:second},
    ],
  });
  assert.match(requests[2].messages.at(-1).content,/Verify the ID/);
  assert.equal(result.answer,second);
  assert.equal(JSON.parse(result.calls[2].result).items[0].OwnerId,second);
});
