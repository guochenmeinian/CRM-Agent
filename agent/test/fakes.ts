/**
 * 测试替身：一个内存里的假 AppWorld 环境服务（当作 fetch 注入）、一份假的 AppWorld 数据目录、一个按剧本跑的假 Agent。
 */
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Config } from "../src/config.js";
import type { TurnRequest, TurnResult, TurnRunner } from "../src/harness/loop.js";
import type { ModelOption, ModelRegistry, Usage } from "../src/models.js";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 模拟 `appworld serve environment`。代码不真的执行，按关键字模拟：
 *   含 like_song      喜欢的歌 +1，输出 "liked"
 *   含 complete_task  交卷
 *   含 raise          执行失败，返回 traceback
 *   含 big_output     输出 20,000 个字符
 * 判分两条测试：恰好喜欢了一首歌、交了卷。
 */
export class FakeAppWorld {
  tasks = new Map<string, { likes: number; completed: boolean }>();
  closed: string[] = [];
  inits: Array<Record<string, unknown>> = [];

  fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1" && url.port === "9") throw new TypeError("fetch failed");   // 没有服务
    const body = JSON.parse(String(init?.body ?? "{}"));
    const out = (o: unknown) => new Response(JSON.stringify({ output: o }), { status: 200, headers: { "content-type": "application/json" } });
    const t = this.tasks.get(body.task_id);
    switch (url.pathname) {
      case "/":
        return new Response('{"message":"Welcome"}');
      case "/initialize":
        if (!String(body.task_id).match(/^[a-z0-9]+_\d$/)) return new Response('{"detail":"bad task"}', { status: 422 });
        this.inits.push(body);
        this.tasks.set(body.task_id, { likes: 0, completed: false });
        return out({ task_id: body.task_id, instruction: `instruction of ${body.task_id}`,
          supervisor: { first_name: "Joyce", last_name: "Weav", email: "joyce@example.com", phone_number: "3155673041" },
          datetime: "2023-05-18T12:00:00" });
      case "/execute": {
        const code = String(body.code);
        if (code.includes("raise")) return out('Execution failed. Traceback:\n  File "<python-input>", line 1\nException: boom');
        if (code.includes("like_song")) t!.likes += 1;
        if (code.includes("complete_task")) t!.completed = true;
        return out(code.includes("big_output") ? "z".repeat(20_000) : code.includes("like_song") ? "liked" : "");
      }
      case "/task_completed":
        return out(!!t?.completed);
      case "/evaluate": {
        const tests = [["liked exactly one song", t!.likes === 1], ["task completed", t!.completed]] as const;
        return out({ success: tests.every(([, ok]) => ok), difficulty: 1, num_tests: 2,
          passes: tests.filter(([, ok]) => ok).map(([r]) => ({ requirement: r, label: "no_op_fail" })),
          failures: tests.filter(([, ok]) => !ok).map(([r]) => ({ requirement: r, trace: `AssertionError: ${r}`, label: "no_op_pass" })) });
      }
      case "/oa/changes":
        return out(t!.likes ? [{ model: "spotify.SongLike", counts: { added: t!.likes, updated: 0, removed: 0 }, added: [{ id: 1, song_id: 1 }], updated: [], removed: [] }] : []);
      case "/close":
        this.closed.push(body.task_id);
        this.tasks.delete(body.task_id);
        return out(null);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

/**
 * 假的 AppWorld 数据目录：dev 两个场景共 3 道题（aaa1111_1、aaa1111_2、bbb2222_1），test_normal 1 道；
 * 带标准解法元数据（难度）和两个应用的 API 文档。
 */
export function appworldData(): string {
  const dir = mkdtempSync(join(tmpdir(), "oa-appworld-"));
  const write = (p: string, s: string) => { mkdirSync(join(dir, p, ".."), { recursive: true }); writeFileSync(join(dir, p), s); };
  write("datasets/dev.txt", "aaa1111_1\naaa1111_2\nbbb2222_1\n");
  write("datasets/test_normal.txt", "ccc3333_1\n");
  write("datasets/train.txt", "");
  write("datasets/test_challenge.txt", "");
  const sup = { first_name: "Joyce", last_name: "Weav", email: "joyce@example.com", phone_number: "3155673041" };
  for (const [id, d] of [["aaa1111_1", 1], ["aaa1111_2", 2], ["bbb2222_1", 3], ["ccc3333_1", null]] as const) {
    write(`tasks/${id}/specs.json`, JSON.stringify({ instruction: `Like a song for ${id}.`, supervisor: sup, datetime: "2023-05-18T12:00:00" }));
    if (d !== null) {
      write(`tasks/${id}/ground_truth/metadata.json`, JSON.stringify({ difficulty: d, num_api_calls: 12 }));
      write(`tasks/${id}/ground_truth/required_apps.json`, JSON.stringify(["spotify"]));
      write(`tasks/${id}/ground_truth/compiled_solution.py`, "def solution(apis, requester):\n    apis.spotify.like_song(song_id=1)\n");
    }
  }
  // 场景补丁：supervisor 和 api_docs 不算场景数据，_fts 是索引影子表
  write("tasks/aaa1111_1/dbs/supervisor.jsonl", JSON.stringify(["INSERT INTO supervisors (first_name, record_hash) VALUES (?, ?)", ["Joyce", "h"], false]) + "\n");
  write("tasks/aaa1111_1/dbs/spotify.jsonl", [
    ["INSERT INTO song_likes (record_hash, user_id, song_id) VALUES (?, ?, ?)", ["h1", 65, 320], false],
    ["INSERT INTO song_likes_fts (rowid) VALUES (?)", [1], false],
    ["UPDATE songs SET record_hash=?, like_count=? WHERE songs.id = ?", ["h2", 9, 320], false],
    ["DELETE FROM user_downloaded_songs WHERE user_downloaded_songs.id = ?", [7], false],
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  write("api_docs/standard/spotify.json", JSON.stringify({ login: {}, like_song: {}, show_liked_songs: {} }));
  write("api_docs/standard/supervisor.json", JSON.stringify({ show_profile: {}, complete_task: {} }));
  write("api_docs/standard/api_docs.json", JSON.stringify({ show_api_doc: {} }));
  return dir;
}

export const MODEL: ModelOption = { id: "fake-model", provider: "main", baseUrl: "http://fake-llm", apiKey: "sk-test", price: [1, 0.1, 2] };
export const USAGE: Usage = { prompt: 1000, cache_read: 400, output: 50 };

export function makeConfig(over: Partial<Config> = {}): Config {
  return { port: 0, host: "127.0.0.1", corsOrigins: [], dataDir: "/nonexistent", appworldData: "/nonexistent",
    appworldUrls: ["http://env-1:9000"], main: null, relay: null, defaultChatModel: "",
    modelPrices: {}, maxSteps: 50, timeoutMs: 5000, databaseUrl: "", redisUrl: "", langfuse: null, langfuseUi: "", ...over };
}

/** 可以快进的时钟：测试里让 KV 的键过期 */
export class Clock {
  t = 1_000_000;
  now = () => this.t;
  advance(ms: number) { this.t += ms; }
}

type Step = ["tool", string, Record<string, unknown>] | ["answer", string] | ["fail", string];

/**
 * 按剧本跑一轮：剧本里的工具调用像真 Agent 一样经 callTool 落到 episode，最后给出回答。
 * 某次调用的结果带 terminate（代码里交了卷）就提前结束，和 pi 的行为一致。
 */
export class FakeAgent {
  seen: Array<{ systemPrompt: string; prompt: string; tools: string[]; history: unknown[]; model: string }> = [];
  constructor(public script: Step[][]) {}

  runner: TurnRunner = async (req: TurnRequest): Promise<TurnResult> => {
    const history = req.history ?? [];
    this.seen.push({ systemPrompt: req.systemPrompt, prompt: req.prompt, tools: req.tools.map((t) => t.name),
      history: [...history], model: req.model.id });
    const fresh: Array<{ role: string; text: string }> = [{ role: "user", text: req.prompt }];
    let answer = "";
    req.onEvent?.({ type: "step_start", step: 1 });
    for (const step of this.script.shift() ?? [["answer", "done"]]) {
      if (step[0] === "fail") return { answer: "", error: step[1], steps: 1, usage: [], transcript: [], messages: history };
      if (step[0] === "tool") {
        const r = await req.callTool(step[1], step[2], 1);
        fresh.push({ role: "tool", text: r.ok ? r.text : `ERROR: ${r.text}` });
        if (r.terminate) break;
      } else {
        answer = step[1];
        fresh.push({ role: "assistant", text: answer });
        req.onEvent?.({ type: "text", step: 1, delta: answer });
      }
    }
    req.onEvent?.({ type: "step_end", step: 1, toolCalls: [], usage: USAGE });
    return { answer, error: "", steps: 1, usage: [USAGE], transcript: fresh, messages: [...history, ...fresh] };
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
// ------------------------------------------------------------------ 假模型（驱动真实的 pi Agent）
export type Call = { name: string; arguments: Record<string, unknown> };
const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function reply(model: any, text: string, calls: Call[] = []) {
  const content = [...(text ? [{ type: "text", text }] : []),
    ...calls.map((c, i) => ({ type: "toolCall", id: `call_${Math.random().toString(36).slice(2)}_${i}`, ...c }))];
  return { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, usage,
    stopReason: calls.length ? "toolUse" : "stop", timestamp: Date.now() };
}

/** 每次被调用按剧本给一条回复；"fail" 表示这次调用在出内容之前就报错 */
export function fakeRegistry(script: Array<Call[] | string | "fail">, seen: any[] = []): ModelRegistry {
  const model = { id: "fake", name: "fake", api: "openai-completions", provider: "main", baseUrl: "http://x",
    reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000, maxTokens: 4096 };
  const streamFn = (m: any, context: any, options: any) => {
    seen.push({ tools: context.tools, options, messages: context.messages, systemPrompt: context.systemPrompt });
    const s = createAssistantMessageEventStream();
    const step = script.shift() ?? "done";
    queueMicrotask(() => {
      if (step === "fail") {
        s.push({ type: "error", reason: "error", error: { ...reply(m, ""), stopReason: "error", errorMessage: "502" } } as any);
        return;
      }
      const msg = typeof step === "string" ? reply(m, step) : reply(m, "", step);
      s.push({ type: "start", partial: { ...msg, content: [] } } as any);
      s.push({ type: "done", reason: msg.stopReason, message: msg } as any);
    });
    return s;
  };
  return { resolve: () => model, streamFn } as unknown as ModelRegistry;
}
