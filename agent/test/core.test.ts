import test from "node:test";
import assert from "node:assert/strict";
import { coreDefinitions, describeObject, localTool } from "../src/agent/tools/core.js";
const catalog = { first:"",last:"",objects:[{object:"Lead",fields:{Id:{type:"id",filterable:true,description:"Lead ID"}}}] };
const core = { catalog, tools: coreDefinitions([],true) };
const r1 = Array.from({length:200},(_,i) => ({ Region:i < 120 ? "East" : "West", IsConverted:i % 4 === 0, Value:i || null }));
const run = (name:string,args:unknown) => localTool(core,name,args,{r1});
test("Core: cohort calculation, projection and paging", () => {
  assert.deepEqual(run("compute", {source:"r1",group_by:["Region"],metrics:[
    {name:"total",op:"count"},{name:"won",op:"count_if",field:"IsConverted",equals:true}],
    derive:[{name:"rate",op:"divide",left:"won",right:"total"},{name:"pct",op:"multiply",left:"rate",right:100}],
    sort:{field:"total",direction:"desc"}}), [
      {Region:"East",total:120,won:30,rate:0.25,pct:25},{Region:"West",total:80,won:20,rate:0.25,pct:25}]);
  assert.deepEqual(run("read_result",{source:"r1",offset:199,fields:["Value"]}),[{Value:199}]);
  assert.deepEqual(run("inspect_result",{source:"r1"}),{total:200,missing:{Region:0,IsConverted:0,Value:1}});
  assert.deepEqual(run("compute",{source:"r1",metrics:[{name:"n",op:"count"}],derive:[{name:"x",op:"divide",left:"n",right:0}]}),[{n:200,x:null}]);
  assert.throws(() => run("compute",{source:"r1",metrics:[{name:"x",op:"sum",field:"Unknown"}]}),/Missing column/);
});
test("Core: lazy schema, playbook allowlist and eval isolation", () => {
  assert.deepEqual(run("list_objects",{}),[{object:"Lead",fields:1}]);
  assert.match(JSON.stringify(run("describe_object",{object:"lead"})),/Lead ID/);
  assert.match(String(run("load_skill",{name:"sales"})),/ConvertedDate/);
  assert.throws(() => run("load_skill",{name:"../agent/system"}));
  assert.throws(() => run("get_agent_conversion_rates_by_period",{}),/unavailable/);
  assert.throws(() => localTool({catalog,tools:coreDefinitions([],false)},"chart",{},{}),/unavailable/);
  assert.throws(() => run("chart",{source:"r1",kind:"bar",title:"Sales",label:"Region",value:"Value",unit:"USD"}),/1-30/);
});

test("all advertised skills load and exclude evaluation-only labels", () => {
  const tool = core.tools.find(t => t.function.name === "load_skill")!;
  const params = tool.function.parameters as { properties: {name:{enum:string[]}} };
  const names = params.properties.name.enum;
  for (const name of ["quotes","sales","service"]) assert.ok(names.includes(name));
  for (const name of names) {
    const body = String(run("load_skill",{name}));
    assert.ok(body.trim().length > 0);
    assert.doesNotMatch(body,/gt_answer|reviewed_dev60|b2[bc]_\d+/);
  }
});

test("Pi distinguishes object searchability from field filterability and preserves legacy field lists", () => {
  const fields = [{ name:"Id", ...catalog.objects[0].fields.Id }];
  for (const searchable of [true, false, undefined]) {
    const objects = [{ ...catalog.objects[0], searchable }];
    assert.deepEqual(describeObject({ ...catalog, objects }, "lead"), {
      object:"Lead", capabilities:{ searchable: searchable ?? null }, fields,
    });
  }
  assert.deepEqual(run("describe_object", {object:"Lead"}), fields);
});
