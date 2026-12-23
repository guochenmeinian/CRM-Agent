import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";

// Deliberately small. Table-producing functions, file access and dynamic SQL are out of scope.
const functions = new Set((
  "count count_star count_if sum avg min max median round abs ceil floor coalesce nullif " +
  "lag lead rank dense_rank row_number first_value last_value date_diff datediff date_trunc " +
  "year month quarter day strftime lower upper trim length concat substr substring " +
  "+ - * / // % ~~ !~~ ||"
).split(" "));

/** Parse with the same engine that runs the query. Never infer dependencies by scanning SQL text. */
async function sources(connection: DuckDBConnection, query: string) {
  const result = await connection.runAndReadAll(
    "SELECT json_serialize_sql(?, skip_empty := true, skip_null := true) AS ast", [query],
  );
  const ast = JSON.parse(String(result.getRowObjects()[0].ast));
  if (ast.error || ast.statements?.length !== 1 || ast.statements[0].node?.type !== "SELECT_NODE")
    throw Error("Use one SELECT or WITH ... SELECT. " + (ast.error_message ?? ""));
  const tables = new Set<string>();
  function visit(value: unknown, scope: Set<string>) {
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, any>;
    if (node.type === "TABLE_FUNCTION" || node.type === "RECURSIVE_CTE_NODE" || node.type === "PIVOT")
      throw Error("Only named datasets and non-recursive SELECTs are supported.");
    if (node.function_name && (!functions.has(String(node.function_name).toLowerCase()) || node.schema || node.catalog))
      throw Error("Unsupported SQL function: " + node.function_name);
    if (node.type === "BASE_TABLE") {
      const name = String(node.table_name).toLowerCase();
      if (node.schema_name || node.catalog_name || !/^[a-z][a-z0-9_]{0,47}$/.test(name))
        throw Error("Use unqualified dataset names.");
      if (!scope.has(name)) tables.add(name);
    }
    if (node.cte_map?.map) {
      scope = new Set(scope);
      for (const entry of node.cte_map.map) {
        visit(entry.value, scope);
        scope.add(entry.key.toLowerCase());
      }
    }
    for (const [key, child] of Object.entries(node)) if (key !== "cte_map") visit(child, scope);
  }
  visit(ast.statements[0].node, new Set());
  if (!tables.size || tables.size > 6) throw Error("Reference 1-6 existing datasets.");
  return [...tables];
}

export async function analyze(query: string, read: (name: string) => Promise<unknown>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const db = await DuckDBInstance.create(":memory:", {
    enable_external_access: "false", autoload_known_extensions: "false", autoinstall_known_extensions: "false",
    memory_limit: "128MB", max_temp_directory_size: "0B", threads: "1",
  });
  try {
    const conn = await db.connect();
    const deadline = AbortSignal.timeout(5000);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const interrupt = () => conn.interrupt();
    stop.addEventListener("abort", interrupt, { once: true });
    try {
      await conn.run("SET lock_configuration = true");
      for (const name of await sources(conn, query)) {
        stop.throwIfAborted();
        const rows = await read(name);
        if (!Array.isArray(rows) || !rows.length || rows.some(r => !r || typeof r !== "object" || Array.isArray(r)))
          throw Error(name + " needs nonempty records. Check the source query.");
        const json = JSON.stringify(rows);
        const shape = await conn.runAndReadAll("SELECT json_structure(?::JSON) AS s", [json]);
        // Values and structure are bound parameters. Only the validated identifier enters SQL.
        await conn.run('CREATE TABLE "' + name + '" AS SELECT rec.* FROM (SELECT unnest(from_json(?, ?)) AS rec)',
          [json, String(shape.getRowObjects()[0].s)]);
      }
      stop.throwIfAborted();
      const result = await conn.streamAndReadUntil(query, 10001);
      if (result.currentRowCount > 10000) throw Error("Over 10000 rows. Aggregate or page explicitly.");
      const names = result.columnNames().map(n => n.toLowerCase());
      if (names.length !== new Set(names).size) throw Error("Alias duplicate output columns.");
      const output = JSON.stringify(result.getRowObjectsJS(), (_, value) => {
        if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
        if (typeof value === "number" && !Number.isFinite(value)) throw Error("Non-finite result. Check denominators.");
        return value;
      });
      stop.throwIfAborted();
      return JSON.parse(output) as Record<string, unknown>[];
    } finally {
      stop.removeEventListener("abort", interrupt);
      conn.closeSync();
    }
  } finally {
    db.closeSync();
  }
}
