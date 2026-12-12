/**
 * 环境服务池：每个服务同一时间只跑一道题，一道题借一个，跑完归还。
 *
 * 地址来自 APPWORLD_URLS（逗号分隔）。compose 里 appworld 服务开了多个副本时，服务名在 Docker 的 DNS 里
 * 对应每个副本的 IP，所以写一个 http://appworld:9000 就行：启动时解析成所有副本的地址。
 * 本机开发用 make appworld-local 起几个进程，写成 http://localhost:9101,http://localhost:9102。
 */
import { lookup } from "node:dns/promises";
import { AppWorldClient, type Fetch } from "./client.js";

const LOCAL = new Set(["localhost", "127.0.0.1", "::1"]);

/** 把服务名展开成每个副本的地址；本机地址和直接写的 IP 原样保留 */
export async function expand(urls: string[], resolve: typeof lookup = lookup): Promise<string[]> {
  const out: string[] = [];
  for (const raw of urls) {
    const u = new URL(raw);
    if (LOCAL.has(u.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) { out.push(raw.replace(/\/+$/, "")); continue; }
    try {
      const addrs = await resolve(u.hostname, { all: true, family: 4 });
      for (const a of addrs) out.push(`${u.protocol}//${a.address}:${u.port || 80}`);
    } catch {
      out.push(raw.replace(/\/+$/, ""));
    }
  }
  return [...new Set(out)];
}

export class EnvPool {
  private readonly free: AppWorldClient[];
  private readonly waiting: Array<(c: AppWorldClient) => void> = [];

  constructor(readonly urls: string[], private readonly http: Fetch = fetch) {
    this.free = urls.map((u) => new AppWorldClient(u, http));
  }

  get size(): number { return this.urls.length; }

  static async create(urls: string[], http: Fetch = fetch): Promise<EnvPool> {
    return new EnvPool(await expand(urls), http);
  }

  /** 借一个服务；都在用时排队 */
  acquire(): Promise<AppWorldClient> {
    if (!this.urls.length) return Promise.reject(new Error("没有可用的 AppWorld 环境服务：检查 APPWORLD_URLS"));
    const c = this.free.shift();
    if (c) return Promise.resolve(c);
    return new Promise((res) => this.waiting.push(res));
  }

  release(c: AppWorldClient): void {
    const next = this.waiting.shift();
    if (next) next(c);
    else this.free.push(c);
  }

  /** 每个服务能不能连上 */
  async status(): Promise<Array<{ url: string; ok: boolean }>> {
    return Promise.all(this.urls.map(async (url) => ({ url, ok: await new AppWorldClient(url, this.http).health() })));
  }
}
