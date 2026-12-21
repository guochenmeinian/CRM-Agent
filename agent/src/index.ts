/**
 * API service entrypoint.
 */
import { MemorySaver, type BaseCheckpointSaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { makeReactRunner } from "./agent/runner.js";
import { buildApp } from "./api/server.js";
import { loadConfig, loadDotenv } from "./config.js";
import { initTracing, shutdownTracing } from "./obs/trace.js";
import { CrmSqlite } from "./sandbox/crm/sqlite.js";
import { CrmTasks } from "./sandbox/crm/tasks.js";
import { MemoryDb, PgDb, type Db } from "./store/db.js";
import { RunStore } from "./store/runs.js";

async function openDb(databaseUrl: string): Promise<{ db: Db; kind: string }> {
  if (!databaseUrl) return { db: new MemoryDb(), kind: "memory" };
  try {
    const pg = await new PgDb(databaseUrl).init();
    return { db: pg, kind: "postgres" };
  } catch (e) {
    console.warn(
      `[store] Postgres unreachable (${e instanceof Error ? e.message : String(e)}), falling back to in-memory store`,
    );
    return { db: new MemoryDb(), kind: "memory" };
  }
}

/** Graph checkpoints sit next to the run store: Postgres tables when it is up, else process memory. */
async function openCheckpointer(databaseUrl: string): Promise<BaseCheckpointSaver> {
  if (!databaseUrl) return new MemorySaver();
  const saver = PostgresSaver.fromConnString(databaseUrl);
  await saver.setup();
  return saver;
}

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  initTracing(config.langfuse);

  const sqlite = new CrmSqlite(config.crmDir);
  const bank = new CrmTasks(config.crmDir);
  const { db, kind } = await openDb(config.databaseUrl);
  const runs = new RunStore(db);
  const checkpointer = await openCheckpointer(kind === "postgres" ? config.databaseUrl : "");

  const app = buildApp({ config, bank, sqlite, runs, db, checkpointer, exec: makeReactRunner({ checkpointer }) });
  const b2b = await sqlite.status("b2b");
  const b2c = await sqlite.status("b2c");
  const addr = await app.listen({ host: config.host, port: config.port });
  console.log(
    `[crmarena-pro] ${addr} · b2b=${b2b.rows} rows · b2c=${b2c.rows} rows · tasks=${bank.load().size} · store=${kind} · checkpoints=${kind}`,
  );

  const stop = async () => {
    await app.close().catch(() => undefined);
    sqlite.close();
    await db.close().catch(() => undefined);
    await shutdownTracing().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

void main();
