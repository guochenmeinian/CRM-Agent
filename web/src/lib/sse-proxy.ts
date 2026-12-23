/**
 * 流式接口的代理：后端断开时结束浏览器连接，客户端按游标补取事件。BACKEND_URL 在运行期读取。
 */
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:8000";

export async function proxySSE(req: Request, path: string): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: await req.text(), signal: req.signal,
    });
  } catch {
    return Response.json({ detail: "后端不可用" }, { status: 502 });
  }
  if (!upstream.ok || !upstream.body) {
    return new Response(upstream.body, { status: upstream.status, headers: { "Content-Type": upstream.headers.get("content-type") || "application/json" } });
  }
  const reader = upstream.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch {
        controller.close();
      }
    },
    cancel() { reader.cancel().catch(() => undefined); },
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}
