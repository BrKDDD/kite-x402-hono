import type { Context, MiddlewareHandler } from "hono";

export type LogFormat = "json" | "dev";

export interface LoggerConfig {
  format?: LogFormat | undefined;
  enabled?: boolean | undefined;
  skipHealthz?: boolean | undefined;
}

export interface AccessLogEntry {
  timestamp: string;
  requestId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  clientIp: string | null;
  contentLength: number | null;
  userAgent: string | null;
}

const accessLogFields = [
  "timestamp",
  "requestId",
  "method",
  "path",
  "status",
  "durationMs",
  "clientIp",
  "contentLength",
  "userAgent",
] as const satisfies readonly (keyof AccessLogEntry)[];

/** Unverified forwarded-header claim; never use for access control. */
export function extractClientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0];
    const client = first ? first.trim() : "";
    if (client.length > 0) return client;
  }

  const realIp = headers.get("x-real-ip");
  if (realIp && realIp.trim().length > 0) {
    return realIp.trim();
  }

  const cfIp = headers.get("cf-connecting-ip");
  if (cfIp && cfIp.trim().length > 0) {
    return cfIp.trim();
  }

  return null;
}

export function formatLogEntry(
  entry: AccessLogEntry,
  format: LogFormat,
): string {
  if (format === "json") {
    if (
      typeof (entry as AccessLogEntry & { toJSON?: unknown }).toJSON ===
      "function"
    )
      return JSON.stringify(entry);

    // Add declared fields that object spread skips, including prototype getters.
    const record: Record<string, unknown> = { ...entry };
    for (const field of accessLogFields) {
      if (!Object.hasOwn(record, field)) record[field] = entry[field];
    }
    return JSON.stringify(record);
  }

  const { status, clientIp } = entry;
  const color = status >= 500 ? 31 : status >= 400 ? 33 : 32;
  const statusStr = process.env.NO_COLOR
    ? String(status)
    : `\x1b[${color}m${status}\x1b[0m`;

  const clean = (value: string) =>
    Array.from(value, (ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159) ? "?" : ch;
    }).join("");
  const ipStr = clientIp ? ` (${clean(clientIp)})` : "";
  return `[${clean(entry.timestamp)}] ${statusStr} ${clean(entry.method)} ${clean(entry.path)} - ${entry.durationMs.toFixed(2)}ms${ipStr} [${clean(entry.requestId)}]`;
}

export function createAccessLogger(
  config: LoggerConfig = {},
  sink: (line: string) => void = console.log,
  resolveClientIp: (c: Context) => string | null = (c) =>
    extractClientIp(c.req.raw.headers),
): MiddlewareHandler {
  const enabled = config.enabled ?? true;
  const format = config.format ?? "json";
  const skipHealthz = config.skipHealthz ?? true;

  if (!enabled) {
    return async (_c, next) => next();
  }

  return async (c, next) => {
    const path = c.req.path;
    if (skipHealthz && (path === "/healthz" || path === "/healthz/")) {
      return next();
    }

    const start = performance.now();
    await next();
    // 诊断字段准备与输出属于同一失败边界；应用执行仍在此边界之外。
    try {
      const durationMs = Math.round((performance.now() - start) * 100) / 100;

      const rawContentLength = c.res.headers.get("content-length");
      const contentLength =
        rawContentLength && /^\d+$/.test(rawContentLength)
          ? Number(rawContentLength)
          : null;

      const entry: AccessLogEntry = {
        timestamp: new Date().toISOString(),
        requestId: c.res.headers.get("x-request-id") ?? "unknown",
        method: c.req.method,
        path,
        status: c.res.status,
        durationMs,
        clientIp: resolveClientIp(c),
        contentLength,
        userAgent: c.req.header("user-agent") ?? null,
      };

      void Promise.resolve(sink(formatLogEntry(entry, format))).catch(() => {});
    } catch {
      // Logging should never throw or disrupt response delivery
    }
  };
}
