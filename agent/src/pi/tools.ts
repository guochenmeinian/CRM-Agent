import { checkQuery } from "./query-guard.js";
import { z } from "zod";
import { analyze } from "../agent/tools/sql.js";
import { describeObject, renderChart } from "../agent/tools/core.js";
import { schemas } from "../agent/tools/registry.js";
import { readSkill, skillDescription } from "../agent/tools/skills.js";
import { resolve } from "../agent/tools/results.js";
import type { ToolDefinition } from "../agent/tools/index.js";
import type { Catalog } from "../agent/prompts.js";
import type { CrmEnv } from "../sandbox/crm/environment.js";
import type { Disabled } from "./features.js";

type Context = {
  off?: Disabled;
  catalog: Catalog;
  env: CrmEnv;
  read: (name: string) => Promise<unknown>;
  signal: AbortSignal;
};
const dataset = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/)
  .describe("New unique snake_case table name, e.g. paid_orders. Use a fresh name on every query.");
const query = z.string().trim().min(1).max(12000);
const fetchSchema = z.strictObject({ query, dataset });

function tool<S extends z.ZodType>(schema: S, description: string, run: (args: z.output<S>, ctx: Context) => unknown, bridgeName?: string) {
  return { bridgeName, parameters: z.toJSONSchema(schema), description, execute: (args: unknown, ctx: Context) => run(schema.parse(args), ctx) };
}

function remote(name: string, description: string) {
  return tool(fetchSchema, description, async ({query}, ctx) => {
    if (ctx.off !== "preflight") checkQuery(ctx.catalog, name, query);
    // Translate only explicit :table.Field references, outside quoted strings and date literals.
    const data: Record<string, unknown> = {};
    for (const match of query.matchAll(/'(?:\\.|[^'\\])*'|:([a-z][a-z0-9_]{0,47})(?:\.\w+)+/g)) {
      const table = match[1];
      if (table && !Object.hasOwn(data, table)) data[table] = await ctx.read(table);
    }
    const result = await ctx.env.tool(name, resolve({query}, data));
    if (result.error) throw Error(result.error);
    return result.value;
  }, name);
}

// The runtime knows capabilities. Business workflows live entirely in Markdown.
const tools = {
  describe_object: tool(schemas.describe_object, "Check SOSL support (capabilities.searchable), field types, relationships and filterability. Filter only on filterable fields.",
    ({object}, ctx) => describeObject(ctx.catalog, object)),
  query_crm_soql: remote("issue_soql_query", "Default for Salesforce records, exact names, IDs, filters and aggregates. Bind previous IDs with IN :paid_orders.Id."),
  search_crm_sosl: remote("issue_sosl_query", "Keyword discovery on searchable objects only. Supply a complete SOSL query, e.g. FIND {warranty} IN ALL FIELDS RETURNING Knowledge__kav(Id, Title, FAQ_Answer__c LIMIT 10). Prefer SOQL for exact field matches."),
  analyze_datasets: tool(fetchSchema, "Run local DuckDB SQL (SELECT only) on previously returned named datasets. Cannot fetch new CRM records. Use for JOIN, grouping, windows or paging. No files, table functions or writes. Alias duplicate fields. Up to 10000 output rows.",
    ({query}, ctx) => analyze(query, ctx.read, ctx.signal)),
  load_skill: tool(schemas.load_skill, skillDescription, ({name}) => readSkill(name)),
  chart: tool(schemas.chart.extend({source: dataset.describe("Existing aggregate dataset name")}),
    "Draw 1-30 aggregate rows with unique labels and explicit units. Sort trends by time. No personal data.",
    async (args, ctx) => renderChart(args, await ctx.read(args.source))),
};

export function piDefinitions(available: ToolDefinition[], free: boolean, off: Disabled = ""): ToolDefinition[] {
  return Object.entries(tools)
    .filter(([name]) => !(off === "skills" && name === "load_skill" || off === "sql" && name === "analyze_datasets"))
    .filter(([name, {bridgeName}]) => (free || name !== "chart") && (!bridgeName || available.some(t => t.function.name === bridgeName)))
    .map(([name, {description, parameters}]) => ({type: "function", function: {name, description, parameters}}));
}

export function execute(name: string, args: unknown, ctx: Context) {
  if (!Object.hasOwn(tools, name)) throw Error("Unknown capability");
  return tools[name as keyof typeof tools].execute(args, ctx);
}
