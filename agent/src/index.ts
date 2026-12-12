/**
 * agent 服务入口：沙盒层（AppWorld 环境服务池）+ harness（pi Agent）+ 存储 + HTTP API，一个进程。
 */
import { buildApp } from "./api/server.js";
import { loadConfig, loadDotenv } from "./config.js";
import { piRunner } from "./harness/loop.js";
import { catalog, ModelRegistry } from "./models.js";
import { AppWorldTasks } from "./sandbox/appworld/tasks.js";
import { EnvPool } from "./sandbox/appworld/pool.js";
import { MemoryKV, RedisKV, type KV } from "./store/kv.js";
import { RunStore } from "./store/runs.js";
import { PgDb } from "./store/db.js";
import { initTracing, shutdownTracing } from "./obs/trace.js";

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  initTracing(config.langfuse);
  if (!config.databaseUrl) throw new Error("DATABASE_URL 未配置：评测记录存在 Postgres 里");
  const db = await new PgDb(config.databaseUrl).init();   // 连不上就别启动
  let kv: KV;
  if (config.redisUrl) {
    const r = new RedisKV(config.redisUrl);
    await r.ping();   // 连不上就别启动，免得悄悄退回内存、重启丢状态
    kv = r;
  } else {
    console.warn("[agent] REDIS_URL 未配置：缓存放内存，只能跑一个实例");
    kv = new MemoryKV();
  }
  const bank = new AppWorldTasks(config.appworldData);
  if (!bank.available) console.warn(`[agent] 没找到 AppWorld 数据：${config.appworldData}`);
  const pool = await EnvPool.create(config.appworldUrls);
  const runner = piRunner(new ModelRegistry());
  const app = buildApp({ config, bank, pool, runs: new RunStore(db), runner, db, kv });

  const shutdown = async () => {
    await app.close();
    await kv.close();
    await db.close();
    await shutdownTracing();   // 把缓冲里的 span 发完
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  await app.listen({ port: config.port, host: config.host });
  console.log(`[agent] http://${config.host}:${config.port}  models=${catalog(config).map((m) => m.id).join(",") || "(none)"}  `
    + `tasks=${bank.load().size}  envs=${pool.size}  postgres=on  redis=${config.redisUrl ? "on" : "memory"}  `
    + `langfuse=${config.langfuse?.host ?? "off"}`);
}

main().catch((err) => {
  console.error("[agent] failed to start:", err);
  process.exit(1);
});
