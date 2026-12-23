import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeRedis, recordedStream, replay, waitForModel } from "../src/redis.js";
import { reviewSignals } from "../src/harness/diagnostics.js";

test("review signals distinguish observations from suspected business mistakes", () => {
  assert.deepEqual(reviewSignals({ score: 1, query_errors: 1 }), []);
  assert.deepEqual(reviewSignals({ score: 0, completed: true, query_errors: 1 }), ["Query error observed", "Submitted · zero credit"]);
  assert.deepEqual(reviewSignals({ score: 0, error: "LLM HTTP 429: busy" }), ["Model HTTP 429", "No submission"]);
  assert.deepEqual(reviewSignals({ score: 0.75, completed: true }), ["Partial credit"]);
});

test("Redis replay excludes the cursor and RPM reservations are atomic", { skip: !process.env.TEST_REDIS_URL }, async t => {
  process.env.CRM_REDIS_URL = process.env.TEST_REDIS_URL;
  process.env.CRM_MODEL_RPM = "2";
  t.after(closeRedis);
  const frames: Record<string, any>[] = [];
  await new Promise<void>(resolve => {
    const stream = recordedStream({ send: e => frames.push(e), end: resolve });
    for (const type of ["status", "tool_start", "tool_end", "result"]) stream.send({ type });
    stream.end();
  });
  const { stream, cursor } = frames[0];
  assert.ok(stream && cursor);
  assert.deepEqual(await replay(stream, cursor), frames.slice(1));
  assert.deepEqual(await replay(stream, frames[3].cursor), []);
  assert.equal(await replay(stream, "0-0"), null);
  const model = randomUUID();
  const results = await Promise.allSettled([1,2,3].map(() => waitForModel("test", model, AbortSignal.timeout(500))));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 2);
  await waitForModel("test", model + "-other");
});
