import assert from "node:assert/strict";
import {test} from "node:test";
import type {AgentMessage} from "@earendil-works/pi-agent-core";
import {buildContext,contextBudget} from "../src/pi/context.js";

const preview = JSON.stringify({result:"r1",total:500,items:Array.from({length:200},(_,i)=>({OrderId:i,Amount:i*10}))});
const history = [
  {role:"system",content:"CRM instructions",timestamp:0},
  {role:"user",content:"统计本季度订单",timestamp:1},
  {role:"assistant",content:[]},
  {role:"toolResult",toolCallId:"callA",toolName:"issue_soql_query",isError:false,content:[{type:"text",text:preview}],timestamp:3},
  {role:"assistant",content:[]},
  {role:"assistant",content:[]},
] as AgentMessage[];
const refs = {r1:{key:"private-key",expires:100}};
test("budget off, sufficient budget and expired results preserve messages",()=>{
  assert.equal(contextBudget("0"),0);
  assert.equal(contextBudget("-3"),16000);
  for(const [budget,now] of [[0,0],[100000,0],[1,100]]) {
    assert.deepEqual(buildContext(history,refs,budget,now).messages,history);
  }
  assert.deepEqual(buildContext(history,{},1,0).messages,history);
});
test("only old, recoverable previews shrink and the source transcript stays unchanged",()=>{
  const original=structuredClone(history);
  const {messages,stats}=buildContext(history,refs,1,0);
  assert.equal(stats.compacted,1);
  assert.ok(stats.after<stats.before && stats.overBudget);
  assert.deepEqual(history,original);
  assert.deepEqual(messages.map(m=>m.role),history.map(m=>m.role));
  assert.doesNotMatch(JSON.stringify(messages),/private-key/);
  assert.equal(messages[1],history[1]);
  assert.equal(messages[0],history[0]);
  const failed=history.map(m=>m.role==="toolResult"?{...m,isError:true}:m);
  assert.deepEqual(buildContext(failed,refs,1,0).messages,failed);
});
