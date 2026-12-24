import assert from "node:assert/strict";
import {test} from "node:test";
import type {AgentMessage} from "@earendil-works/pi-agent-core";
import {buildContext,contextBudget} from "../src/pi/context.js";
import {ResultStore} from "../src/agent/tools/store.js";

const history = [
  {role:"system",content:"CRM instructions",timestamp:0},
  {role:"user",content:"统计本季度订单",timestamp:1},
  {role:"assistant",content:[]},
  {role:"toolResult",toolCallId:"a",content:[{type:"text",text:"orders".repeat(1000)}]},
  {role:"assistant",content:[]},
  {role:"toolResult",toolCallId:"b",content:[]},
  {role:"toolResult",toolCallId:"c",content:[]},
  {role:"assistant",content:[]},
] as AgentMessage[];
test("window-relative threshold and hard guard",async()=>{
  assert.equal(contextBudget(100000,"0"),0);
  assert.equal(contextBudget(100000,"-3"),80000);
  for(const budget of [0,80000]) {
    const view = await buildContext(history,undefined,100000,budget,async()=>assert.fail());
    assert.equal(view.messages,history);
  }
  await assert.rejects(buildContext(history,undefined,100,0,async()=>""),/capacity/);
});
test("summary is frozen across requests and keeps parallel calls intact",async()=>{
  const original=structuredClone(history);
  const view=await buildContext(history,undefined,100000,1000,async source=>{
    assert.match(source,/orders/);
    return "订单来自 orders，待统计";
  });
  assert.equal(view.stats.compacted,1);
  assert.deepEqual(history,original);
  assert.equal(view.messages[2],history[1]);
  assert.deepEqual(view.messages.slice(3),history.slice(4));
  const resumed=await buildContext([...history,history[1]],view.checkpoint,100000,1000,async()=>assert.fail());
  assert.deepEqual(resumed.messages.slice(0,-1),view.messages);
  const failed=await buildContext(history,undefined,100000,1000,async()=>{throw Error()});
  assert.ok(failed.stats.failed);
  assert.equal(failed.messages,history);
});
test("result store accepts a 9 MiB value and rejects oversized results",async()=>{
  const store=new ResultStore();
  const value="x".repeat(9*1024*1024);
  const ref=await store.put("test",value);
  assert.equal(await store.get("test",ref),value);
  await assert.rejects(store.put("test",value.repeat(4)),/32 MiB/);
});
