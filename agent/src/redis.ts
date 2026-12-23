import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Redis } from "ioredis";
import type { Emit } from "./sandbox/types.js";

let client: Redis | undefined;
export function agentRedis() {
  const url = process.env.CRM_REDIS_URL;
  if (!url) return undefined;
  if (!client) {
    client = new Redis(url, { maxRetriesPerRequest: 1, connectTimeout: 1500, commandTimeout: 3000 });
    client.on("error", () => console.warn("[agent] Redis connection unavailable"));
  }
  return client;
}
export function closeRedis() {
  client?.disconnect();
  client = undefined;
}

// Redis server time keeps the sliding window consistent across processes.
const reserve = `
local t = redis.call('TIME')
local now = t[1]*1000 + math.floor(t[2]/1000)
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-60000)
if redis.call('ZCARD',KEYS[1]) >= tonumber(ARGV[1]) then
  return tonumber(redis.call('ZRANGE',KEYS[1],0,0,'WITHSCORES')[2])+60000-now
end
redis.call('ZADD',KEYS[1],now,ARGV[2])
redis.call('PEXPIRE',KEYS[1],60000)
return 0`;

export async function waitForModel(provider: string, model: string, signal?: AbortSignal) {
  const rpm = Number(process.env.CRM_MODEL_RPM || 0);
  if (rpm === 0) return;
  if (!Number.isSafeInteger(rpm) || rpm < 1) throw Error("Invalid CRM_MODEL_RPM");
  const redis = agentRedis();
  if (!redis) throw Error("CRM_MODEL_RPM requires CRM_REDIS_URL");
  for (;;) {
    signal?.throwIfAborted();
    const wait = Number(await redis.eval(reserve, 1, `crm:rpm:${provider}:${model}`, rpm, randomUUID()));
    if (!wait) return;
    await sleep(wait, undefined, { signal });
  }
}

// The opaque stream key is a short-lived capability. Never use a public run id here.
type Sink = { send: Emit; end: () => void };
export function recordedStream(sink: Sink, redis = agentRedis()): Sink {
  if (!redis) return sink;
  const stream = randomUUID();
  const key = "crm:events:" + stream;
  let pending = Promise.resolve();
  let disabled = false;
  return {
    send(event) {
      pending = pending.then(async () => {
        if (!disabled) {
          try {
            const result = await redis.multi().xadd(key, "MAXLEN", "1024", "*", "event", JSON.stringify(event))
              .expire(key, 600).exec();
            const cursor = result?.[0]?.[1];
            if (typeof cursor === "string") {
              sink.send({ ...event, stream, cursor });
              return;
            }
          } catch { /* keep forwarding live events during a Redis outage */ }
          disabled = true;
        }
        sink.send(event);
      });
    },
    end() { void pending.finally(sink.end); },
  };
}

export async function replay(stream: string, cursor: string, redis = agentRedis()) {
  if (!redis) return null;
  const key = "crm:events:" + stream;
  const entries = await redis.xrange(key, cursor, "+", "COUNT", 129);
  if (entries[0]?.[0] !== cursor) return null;
  return entries.slice(1).map(([id, fields]) => ({ ...JSON.parse(fields[1]), stream, cursor: id }));
}
