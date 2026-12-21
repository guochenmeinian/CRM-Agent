/**
 * OpenTelemetry tracing -> OTLP (Langfuse). No-op when LANGFUSE_* is not configured.
 */
import { context, trace, SpanStatusCode, type Attributes, type Span } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

export interface ObsConfig {
  host: string;
  publicKey: string;
  secretKey: string;
}

export const tracer = () => trace.getTracer("crm-langgraph");

let active: { provider: NodeTracerProvider; cfg: ObsConfig } | null = null;
const pending = new Set<Promise<unknown>>();

export function initTracing(cfg: ObsConfig | null, processor?: SpanProcessor): boolean {
  if (!cfg && !processor) return false;
  const spanProcessors = processor
    ? [processor]
    : [
        new BatchSpanProcessor(
          new OTLPTraceExporter({
            url: `${cfg!.host.replace(/\/$/, "")}/api/public/otel/v1/traces`,
            headers: { Authorization: basicAuth(cfg!) },
          }),
          { scheduledDelayMillis: 2000 },
        ),
      ];
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": "crm-langgraph" }),
    spanProcessors,
  });
  provider.register();
  active = cfg ? { provider, cfg } : { provider, cfg: { host: "", publicKey: "", secretKey: "" } };
  return true;
}

export async function shutdownTracing(): Promise<void> {
  if (!active) return;
  await Promise.allSettled([...pending]);
  await active.provider.shutdown().catch((e) => console.warn("[obs] shutdown:", e));
  trace.disable();
  context.disable();
  active = null;
  projectId = null;
}

const basicAuth = (c: ObsConfig) => `Basic ${Buffer.from(`${c.publicKey}:${c.secretKey}`).toString("base64")}`;

let projectId: Promise<string | null> | null = null;
export function langfuseProject(http: typeof fetch = fetch): Promise<string | null> {
  if (!active?.cfg.host) return Promise.resolve(null);
  const cfg = active.cfg;
  projectId ??= http(`${cfg.host.replace(/\/$/, "")}/api/public/projects`, {
    headers: { Authorization: basicAuth(cfg) },
  })
    .then(async (r) => (r.ok ? ((await r.json()) as { data?: Array<{ id: string }> }).data?.[0]?.id ?? null : null))
    .catch(() => null)
    .then((id) => {
      if (!id) projectId = null;
      return id;
    });
  return projectId;
}

export function json(v: unknown, max = 20_000): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)}…(+${s.length - max} chars)` : s;
}

export function attrs(a: Record<string, unknown>): Attributes {
  const out: Attributes = {};
  for (const [k, v] of Object.entries(a)) {
    if (v === undefined || v === null) continue;
    out[k] = (typeof v === "object" && !Array.isArray(v) ? json(v) : v) as Attributes[string];
  }
  return out;
}

export function traceAttrs(t: {
  name: string;
  sessionId?: string;
  tags?: string[];
  input?: unknown;
  metadata?: Record<string, unknown>;
}): Attributes {
  const meta = Object.fromEntries(
    Object.entries(t.metadata ?? {}).map(([k, v]) => [`langfuse.trace.metadata.${k}`, v]),
  );
  return attrs({
    "langfuse.trace.name": t.name,
    "session.id": t.sessionId,
    "langfuse.session.id": t.sessionId,
    "langfuse.trace.tags": t.tags?.filter(Boolean),
    "langfuse.trace.input": t.input === undefined ? undefined : json(t.input),
    ...meta,
  });
}

export async function inSpan<T>(name: string, a: Attributes, fn: (span: Span) => Promise<T>): Promise<T> {
  return tracer().startActiveSpan(name, { attributes: a }, async (span) => {
    try {
      return await fn(span);
    } catch (e) {
      fail(span, e);
      throw e;
    } finally {
      span.end();
    }
  });
}

export function fail(span: Span, e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  span.setStatus({ code: SpanStatusCode.ERROR, message: msg.slice(0, 500) });
  span.setAttribute("langfuse.observation.level", "ERROR");
  span.setAttribute("langfuse.observation.status_message", msg.slice(0, 500));
}

export const currentTraceId = () => trace.getActiveSpan()?.spanContext().traceId ?? "";

export function postRewardScore(traceId: string, score: number, metric: string, http: typeof fetch = fetch): void {
  if (!active?.cfg.host || !traceId) return;
  const host = active.cfg.host.replace(/\/$/, "");
  const auth = basicAuth(active.cfg);
  const p = http(`${host}/api/public/scores`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: auth },
    body: JSON.stringify({ traceId, name: metric, value: score, dataType: "NUMERIC" }),
  })
    .then(r => { if (!r.ok) console.warn("[obs] score rejected", r.status); })
    .catch(() => console.warn("[obs] score delivery failed"))
    .finally(() => pending.delete(p));
  pending.add(p);
}
