import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { disabled, featurePrompt } from "../src/pi/features.js";
import { piDefinitions, execute } from "../src/pi/tools.js";
import { PROMPTS_DIR } from "../src/agent/prompts.js";

test("one Pi feature at a time, with matching prompt and tool inventory", () => {
  const prompt = readFileSync(join(PROMPTS_DIR,"agent/pi.md"),"utf8");
  const names = (off: "skills"|"sql"|"") => piDefinitions([],false,off).map(t=>t.function.name);
  assert.throws(()=>disabled("skills,sql"));
  assert.equal(featurePrompt(prompt,"context"),featurePrompt(prompt,""));
  assert.doesNotMatch(featurePrompt(prompt,""), /\[\[/);
  assert.match(featurePrompt(prompt,""), /analyze_datasets/);
  for (const [off,name] of [["skills","load_skill"],["sql","analyze_datasets"]] as const) {
    assert.deepEqual(names(off),names("").filter(n=>n!==name));
    assert.doesNotMatch(featurePrompt(prompt,off),off==="sql"?/analyze_datasets|local SQL/:/relevant skill/);
  }
});

test("preflight ablation preserves argument validation and forwards queries to CRM", async () => {
  const ctx = {catalog:{objects:[]},env:{tool:async()=>({value:42})}};
  const a = {query:"warranty",dataset:"articles"};
  await assert.rejects(async()=>execute("search_crm_sosl",a,ctx as never), /Expected complete/);
  assert.equal(await execute("search_crm_sosl",a,{...ctx,off:"preflight"} as never),42);
  assert.throws(()=>execute("search_crm_sosl",{...a,dataset:"!"},{...ctx,off:"preflight"} as never));
});
