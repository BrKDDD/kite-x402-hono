import type { Context, MiddlewareHandler } from "hono";

export type LogFormat = "json" | "dev";

export interface LoggerConfig {
  format?: LogFormat | undefined;
  enabled?: boolean | undefined;
  skipHealthz?: boolean | undefined;
  /** Log a completed request with a null address if its custom IP resolver throws. */
  logOnClientIpError?: boolean | undefined;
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
    let record: object = entry;
    if (
      typeof (entry as AccessLogEntry & { toJSON?: unknown }).toJSON !==
      "function"
    ) {
      // Add declared fields that object spread skips, including prototype getters.
      const declaredFields: Record<string, unknown> = { ...entry };
      for (const field of accessLogFields) {
        if (!Object.hasOwn(declaredFields, field))
          declaredFields[field] = entry[field];
      }
      record = declaredFields;
    }
    // Unicode-aware line readers also split on NEL and Unicode separators.
    return JSON.stringify(record).replace(
      /[\u0085\u2028\u2029]/g,
      (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  }

  const { status, clientIp } = entry;
  const color = status >= 500 ? 31 : status >= 400 ? 33 : 32;
  const statusStr = process.env.NO_COLOR
    ? String(status)
    : `\x1b[${color}m${status}\x1b[0m`;

  const clean = (value: string) =>
    Array.from(value, (ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 ||
        (code >= 127 && code <= 159) ||
        code === 0x2028 ||
        code === 0x2029
        ? "?"
        : ch;
    }).join("");
  const ipStr = clientIp ? ` (${clean(clientIp)})` : "";
  return `[${clean(entry.timestamp)}] ${statusStr} ${clean(entry.method)} ${clean(entry.path)} - ${entry.durationMs.toFixed(2)}ms${ipStr} [${clean(entry.requestId)}]`;
}

export function createAccessLogger(
  config: LoggerConfig = {},
  sink: (line: string) => void = console.log,
  resolveClientIp?: (c: Context) => string | null,
): MiddlewareHandler {
  const enabled = config.enabled ?? true;
  const format = config.format ?? "json";
  const skipHealthz = config.skipHealthz ?? true;
  const logOnClientIpError = config.logOnClientIpError ?? false;

  if (!enabled) {
    return async (_c, next) => next();
  }

  return async (c, next) => {
    const path = c.req.path;
    const method = c.req.method;
    if (
      skipHealthz &&
      (method === "GET" || method === "HEAD") &&
      (path === "/healthz" || path === "/healthz/")
    ) {
      return next();
    }

    const start = performance.now();
    // Downstream middleware may rewrite or remove incoming request headers.
    let userAgent: string | null = null;
    try {
      userAgent = c.req.header("user-agent") ?? null;
    } catch {
      // An unavailable diagnostic field must not prevent request handling.
    }
    let incomingClientIp: string | null = null;
    if (resolveClientIp === undefined) {
      try {
        incomingClientIp = extractClientIp(c.req.raw.headers);
      } catch {
        // An unavailable diagnostic field must not prevent request handling.
      }
    }
    await next();
    // 诊断字段准备与输出属于同一失败边界；应用执行仍在此边界之外。
    try {
      const durationMs = Math.round((performance.now() - start) * 100) / 100;

      const rawContentLength = c.res.headers.get("content-length");
      const parsedLength =
        rawContentLength && /^\d+$/.test(rawContentLength)
          ? Number(rawContentLength)
          : NaN;
      const contentLength = Number.isSafeInteger(parsedLength)
        ? parsedLength
        : null;

      let clientIp = incomingClientIp;
      if (resolveClientIp) {
        try {
          clientIp = resolveClientIp(c);
        } catch (error) {
          if (!logOnClientIpError) throw error;
        }
      }

      const entry: AccessLogEntry = {
        timestamp: new Date().toISOString(),
        requestId: c.res.headers.get("x-request-id") ?? "unknown",
        method,
        path,
        status: c.res.status,
        durationMs,
        clientIp,
        contentLength,
        userAgent,
      };

      void Promise.resolve(sink(formatLogEntry(entry, format))).catch(() => {});
    } catch {
      // Logging should never throw or disrupt response delivery
    }
  };
}
