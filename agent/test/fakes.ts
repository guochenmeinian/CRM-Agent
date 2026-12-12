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
  /** /oa/task 收到的指令（对话时换掉的当前任务） */
  retasks: string[] = [];
  /** /oa/submit 收到的答案（评测适配器代交的） */
  submits: unknown[] = [];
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
        return out(code.includes("big_output") ? "z".repeat(20_000) : code.includes("like_song") ? "liked" : "Execution successful.");   // 真服务没有打印输出时也是这句
      }
      case "/task_completed":
        return out(!!t?.completed);
      case "/evaluate": {
        const tests = [["liked exactly one song", t!.likes === 1], ["task completed", t!.completed]] as const;
        return out({ success: tests.every(([, ok]) => ok), difficulty: 1, num_tests: 2,
          passes: tests.filter(([, ok]) => ok).map(([r]) => ({ requirement: r, label: "no_op_fail" })),
          failures: tests.filter(([, ok]) => !ok).map(([r]) => ({ requirement: r, trace: `AssertionError: ${r}`, label: "no_op_pass" })) });
      }
      case "/oa/task":
        this.retasks.push(body.instruction);
        t!.completed = false;
        return out({ instruction: body.instruction, status: null, answer: "<<NOT_GIVEN>>" });
      case "/oa/submit":
        this.submits.push(body.answer);
        t!.completed = true;
        return out({ answer: JSON.stringify(body.answer), status: body.status });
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
 * 按剧本跑：每次调用 runner（一段对话）取剧本的下一段。剧本里每一项是模型的一次回复：
 *   ["tool", "execute", {code}]  回复一个代码块；["answer", text] 回复一段文字；["fail", msg] 这段对话出错。
 * 每次回复像真 Agent 一样交给 req.act，act 决定接着说（next）还是结束；剧本用完也结束。
 * 调度 agent 发任务时 act 里会再调 runner，取的是剧本里的下一段——所以剧本按调用的先后排。
 */
export class FakeAgent {
  /** prompt = 这段对话的最后一条消息，preamble = 它之前的提示词消息 */
  seen: Array<{ preamble: string; prompt: string; model: string; history: unknown[]; system: string }> = [];
  constructor(public script: Step[][]) {}

  runner: TurnRunner = async (req: TurnRequest): Promise<TurnResult> => {
    const history = req.history ?? [];
    const prompt = req.messages.at(-1)!.content;
    this.seen.push({ preamble: req.messages.slice(0, -1).map((m) => m.content).join(""), prompt, model: req.model.id, history, system: req.systemPrompt ?? "" });
    const counter = req.counter ?? { n: 0 };
    const fresh: Array<{ role: string; text: string }> = [{ role: "user", text: prompt }];
    const script = this.script.shift() ?? [["answer", "done"]];
    let steps = 0;
    let last = "";
    for (const step of script) {
      if (step[0] === "fail") return { answer: "", error: step[1], steps, usage: [], transcript: [], messages: history };
      const text = step[0] === "tool" ? `\`\`\`python\n${String(step[2].code ?? "")}\n\`\`\`` : step[1];
      steps += 1;
      const at = ++counter.n;
      req.onEvent?.({ type: "step_start", step: at });
      req.onEvent?.({ type: "text", step: at, delta: text });
      fresh.push({ role: "assistant", text });
      last = text;
      const a = await req.act(text, { step: at, call: (name, args) => req.callTool(name, args, at) });
      req.onEvent?.({ type: "step_end", step: at, toolCalls: [], usage: USAGE });
      if (a.done || a.next === undefined) break;
      fresh.push({ role: "user", text: a.next });
    }
    return { answer: last, error: "", steps, usage: Array.from({ length: steps }, () => USAGE), transcript: fresh, messages: [...history, ...fresh] };
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
// ------------------------------------------------------------------ 假模型（驱动真实的 pi Agent）
const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function reply(model: any, text: string) {
  const content = text ? [{ type: "text", text }] : [];
  return { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, usage,
    stopReason: "stop", timestamp: Date.now() };
}

/** 假模型：按剧本依次回复一段文字（"fail" = 这次调用报错），剧本用完就一直回 "done" */
export function fakeRegistry(script: Array<string | "fail">, seen: any[] = []): ModelRegistry {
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
      const msg = reply(m, step);
      s.push({ type: "start", partial: { ...msg, content: [] } } as any);
      s.push({ type: "done", reason: msg.stopReason, message: msg } as any);
    });
    return s;
  };
  return { resolve: () => model, streamFn } as unknown as ModelRegistry;
}
