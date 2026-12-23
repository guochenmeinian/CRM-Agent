import test from "node:test";
import assert from "node:assert/strict";
import { checkQuery } from "../src/pi/query-guard.js";
import { analyze } from "../src/agent/tools/sql.js";

const field = { type:"textarea", description:"description", filterable:false };
const catalog = { first:"", last:"", objects:[
  {object:"Case",fields:{Description:field}},
  {object:"Issue__c",searchable:false,fields:{Description:field}},
]};
test("preflight respects filterability and SOSL capabilities without blocking projection or literals", () => {
  const check = (q:string) => checkQuery(catalog, "issue_soql_query", q);
  assert.throws(() => check("SELECT Id FROM Case WHERE (Subject LIKE '%notification%' OR Description LIKE '%feature%')"), /not filterable/);
  check("SELECT Description FROM Case WHERE Subject = 'OR Description LIKE'");
  check("SELECT Id FROM Case WHERE IssueId__c IN :issues.Id");
  assert.throws(() => checkQuery(catalog,"issue_sosl_query","FIND {feature} RETURNING Case(Id), Issue__c(Id,Name)"), /does not support SOSL/);
  checkQuery(catalog,"issue_sosl_query","FIND {feature} RETURNING Case(Id,Description)");
});
test("routing: retain all issue ties and compare product experience from unrelated cases", async () => {
  const rows = [
    {owner:"A",issue:"Updates",product:"Other",status:"Closed"},
    {owner:"B",issue:"Updates",product:"Other",status:"Closed"},
    {owner:"B",issue:"Latency",product:"Editor",status:"Closed"},
    {owner:"B",issue:"Latency",product:"Other",status:"Open"},
    {owner:"C",issue:"Latency",product:"Editor",status:"Closed"},
    {owner:"C",issue:"Latency",product:"Editor",status:"Closed"},
  ];
  const ranking = await analyze(`SELECT owner,
    COUNT(*) FILTER (WHERE status='Closed' AND issue='Updates') AS by_issue,
    COUNT(*) FILTER (WHERE status='Closed' AND product='Editor') AS by_product,
    COUNT(*) FILTER (WHERE status <> 'Closed') AS workload
    FROM cases GROUP BY owner ORDER BY by_issue DESC, by_product DESC, workload ASC`,async()=>rows);
  assert.deepEqual(ranking.map(r=>r.owner),["B","A","C"]);
});
test("SOQL aggregate sorting uses expressions and suggests known custom fields", () => {
  const check = (q:string) => checkQuery({first:"", last:"", objects:[
    {object:"Issue__c", fields:{Description__c:field}},
  ]}, "issue_soql_query", q);
  assert.throws(() => check("SELECT OwnerId, COUNT(Id) total FROM Case GROUP BY OwnerId ORDER BY total DESC"), /ORDER BY COUNT/);
  check("SELECT OwnerId, COUNT(Id) total FROM Case GROUP BY OwnerId ORDER BY COUNT(Id) DESC");
  assert.throws(() => check("SELECT Id FROM Issue__c WHERE Description LIKE '%abc%'"), /Description__c/);
});

test("reject bare search terms and SQL joins before CRM execution, preserving valid lookups", () => {
  const search = (q:string) => checkQuery(catalog, "issue_sosl_query", q);
  for (const q of ["refund policy", "FIND 'refund' IN ALL FIELDS"])
    assert.throws(() => search(q), /FIND [{]keywords[}]/);
  search(" find {warranty} IN ALL FIELDS RETURNING Knowledge__kav(Id, Title, FAQ_Answer__c LIMIT 10)");
  const select = (q:string) => checkQuery(catalog, "issue_soql_query", q);
  assert.throws(() => select("SELECT c.Id FROM Case c JOIN OrderItem oi ON c.OrderItemId__c = oi.Id"), /IN .*SELECT/);
  select("SELECT Id FROM Case WHERE Subject = 'How to join a call' AND OrderItemId__c IN (SELECT Id FROM OrderItem)");
});
