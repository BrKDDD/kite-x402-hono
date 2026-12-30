import { describe, expect, test } from "bun:test";
import {
  AuditTraceEmitter,
  type AuditEventTrace,
} from "../src/audit-trace-emitter.js";
import { structuredErrorLogger } from "../src/middleware/structuredErrorLogger.js";

/**
 * Independent reference models for the gateway's audit and error-trace emitters.
 *
 * Neither model calls the production implementation to derive expectations.
 * The audit model implements its own field-snapshot, validation, deep-copy and
 * FIFO retention rules over deterministic event histories. The error-logger
 * model implements the request-id grammar, log-line field whitelist and public
 * response contract independently.
 */

const EVENT_TYPES = [
  "PAYMENT_AUTH",
  "PAYMENT_VERIFIED",
  "PAYMENT_SETTLED",
  "AUTH_FAILED",
] as const;
const DECLARED_FIELDS = [
  "traceId",
  "eventType",
  "latencyMs",
  "payerAddress",
  "amountUnits",
  "network",
  "metadata",
] as const;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const VALID_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AuditEventInput = Omit<AuditEventTrace, "timestamp">;

interface RefAuditState {
  readonly traces: readonly AuditEventTrace[];
  readonly maxTraces: number;
}

function refDeepCopy<T>(value: T): T {
  if (Array.isArray(value)) return value.map(refDeepCopy) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value))
      out[key] = refDeepCopy(item);
    return out as T;
  }
  return value;
}

function refSnapshotEvent(
  event: AuditEventInput,
  timestamp: string,
): AuditEventInput & { timestamp: string } {
  const full: Record<string, unknown> = { timestamp };
  for (const field of DECLARED_FIELDS) {
    if (Object.hasOwn(event, field)) {
      full[field] = (event as Record<string, unknown>)[field];
    } else {
      const inherited = (event as Record<string, unknown>)[field];
      if (inherited !== undefined) full[field] = inherited;
    }
  }
  return full as AuditEventInput & { timestamp: string };
}

function refEmit(
  state: RefAuditState,
  event: AuditEventInput,
  timestamp: string,
): AuditEventTrace | undefined {
  const full = refSnapshotEvent(event, timestamp);
  if (typeof full.traceId !== "string" || full.traceId.trim().length === 0)
    return undefined;
  if (!Number.isFinite(full.latencyMs) || full.latencyMs < 0) return undefined;
  if (!(EVENT_TYPES as readonly string[]).includes(full.eventType))
    return undefined;
  const stored = refDeepCopy(full);
  const traces = [...state.traces, stored];
  return refDeepCopy(
    traces.length > state.maxTraces ? traces[traces.length - 1]! : stored,
  );
}

function refCommit(
  state: RefAuditState,
  event: AuditEventInput,
  timestamp: string,
):
  | {
      readonly ok: true;
      readonly state: RefAuditState;
      readonly returned: AuditEventTrace;
    }
  | { readonly ok: false } {
  const full = refSnapshotEvent(event, timestamp);
  if (typeof full.traceId !== "string" || full.traceId.trim().length === 0)
    return { ok: false };
  if (!Number.isFinite(full.latencyMs) || full.latencyMs < 0)
    return { ok: false };
  if (!(EVENT_TYPES as readonly string[]).includes(full.eventType))
    return { ok: false };
  const stored = refDeepCopy(full);
  const traces = [...state.traces, stored];
  const retained =
    traces.length > state.maxTraces ? traces.slice(-state.maxTraces) : traces;
  return {
    ok: true,
    state: { ...state, traces: retained },
    returned: refDeepCopy(stored),
  };
}

function stripTimestamp(trace: AuditEventTrace): AuditEventInput {
  const { timestamp: _timestamp, ...rest } = trace;
  void _timestamp;
  return rest;
}

function makeEvent(overrides: Partial<AuditEventInput> = {}): AuditEventInput {
  return {
    traceId: "trace-1",
    eventType: "PAYMENT_AUTH",
    latencyMs: 12,
    ...overrides,
  };
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function pick<T>(random: () => number, pool: readonly T[]): T {
  return pool[Math.floor(random() * pool.length)]!;
}

const TRACE_IDS = ["t1", "t2", "t3", "t4", "", "   ", 42, null];
const EVENT_TYPES_POOL: unknown[] = [...EVENT_TYPES, "UNKNOWN", "", null, 123];
const LATENCY_POOL: unknown[] = [0, 1, 12.5, -1, NaN, Infinity, "12", null];
const OPTIONAL_POOL: unknown[] = [
  undefined,
  "0xPayerA",
  "1000",
  "eip155:2368",
  { note: "abc", nested: [1, 2] },
  null,
];

describe("audit trace emitter independent reference model", () => {
  test("rejects invalid trace limits and invalid events without mutating state", () => {
    for (const limit of [
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 2,
    ]) {
      expect(() => new AuditTraceEmitter(limit)).toThrow();
    }
    const emitter = new AuditTraceEmitter(3);
    let state: RefAuditState = { traces: [], maxTraces: 3 };
    const invalid: Array<Partial<AuditEventInput>> = [
      { traceId: "" },
      { traceId: "   " },
      { traceId: 42 as unknown as string },
      { latencyMs: -1 },
      { latencyMs: NaN },
      { latencyMs: Infinity },
      { latencyMs: "12" as unknown as number },
      { eventType: "UNKNOWN" as AuditEventInput["eventType"] },
      { eventType: "" as AuditEventInput["eventType"] },
      { eventType: 1 as unknown as AuditEventInput["eventType"] },
    ];
    for (const override of invalid) {
      const event = makeEvent(override);
      expect(refEmit(state, event, "2026-12-29T00:00:00.000Z")).toBeUndefined();
      expect(() => emitter.emit(event)).toThrow();
      expect(emitter.getTraces()).toEqual(state.traces);
    }
  });

  test("snapshots inherited and stateful declared fields once", () => {
    const emitter = new AuditTraceEmitter(2);
    let reads = 0;
    const proto = { payerAddress: "0xInherited", network: "eip155:2368" };
    const event = Object.create(proto) as AuditEventInput;
    Object.defineProperty(event, "traceId", {
      enumerable: true,
      get: () => {
        reads++;
        return reads === 1 ? "trace-ok" : "trace-mutated";
      },
    });
    Object.defineProperty(event, "latencyMs", { value: 7, enumerable: true });
    Object.defineProperty(event, "eventType", {
      value: "PAYMENT_VERIFIED",
      enumerable: true,
    });
    Object.defineProperty(event, "payerAddress", {
      value: undefined,
      enumerable: true,
    });

    const emitted = emitter.emit(event);
    expect(reads).toBe(1);
    expect(emitted.traceId).toBe("trace-ok");
    expect(emitted.payerAddress).toBeUndefined(); // own undefined beats prototype
    expect(emitted.network).toBe("eip155:2368");
  });

  test("returns deep copies and truncates retained traces FIFO", () => {
    const emitter = new AuditTraceEmitter(2);
    let state: RefAuditState = { traces: [], maxTraces: 2 };
    const events: AuditEventInput[] = [
      makeEvent({ traceId: "t1", metadata: { nested: [1] } }),
      makeEvent({ traceId: "t2", metadata: { nested: [1] } }),
      makeEvent({ traceId: "t3" }),
    ];
    for (const event of events) {
      const before = refCommit(state, event, "2026-12-29T00:00:00.000Z");
      expect(before.ok).toBe(true);
      if (!before.ok) throw new Error("unexpected invalid event");
      const emitted = emitter.emit(event);
      expect(stripTimestamp(emitted)).toEqual(stripTimestamp(before.returned));
      expect(ISO_TIMESTAMP.test(emitted.timestamp)).toBe(true);
      state = before.state;
      if (emitted.metadata !== undefined) {
        (emitted.metadata as Record<string, unknown>)["nested"] = ["mutated"];
        expect(stripTraces(emitter.getTraces())).toEqual(
          stripTraces(state.traces),
        );
      }
      expect(stripTraces(emitter.getTraces())).toEqual(
        stripTraces(state.traces),
      );
    }
    expect(emitter.getTraces().map((t) => t.traceId)).toEqual(["t2", "t3"]);

    const first = emitter.getTraces()[0]!;
    (first.metadata as Record<string, unknown>)["nested"] = ["mutated"];
    const fresh = emitter.getTraces()[0]!;
    expect(fresh.metadata).toEqual({ nested: [1] });

    emitter.clear();
    state = { traces: [], maxTraces: 2 };
    expect(emitter.getTraces()).toEqual([]);
    expect(state.traces).toEqual([]);
  });

  test("agrees with the model over deterministic event histories", () => {
    let steps = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const random = seededRandom(seed * 2246822519);
      const maxTraces = 1 + Math.floor(random() * 4);
      const emitter = new AuditTraceEmitter(maxTraces);
      let state: RefAuditState = { traces: [], maxTraces };
      for (let step = 0; step < 60; step++) {
        if (random() < 0.05) {
          emitter.clear();
          state = { traces: [], maxTraces };
        } else {
          const event = makeEvent({
            traceId: pick(random, TRACE_IDS) as string,
            eventType: pick(
              random,
              EVENT_TYPES_POOL,
            ) as AuditEventInput["eventType"],
            latencyMs: pick(random, LATENCY_POOL) as number,
            ...(random() < 0.4
              ? { payerAddress: pick(random, OPTIONAL_POOL) as string }
              : {}),
            ...(random() < 0.4
              ? { amountUnits: pick(random, OPTIONAL_POOL) as string }
              : {}),
            ...(random() < 0.4
              ? { network: pick(random, OPTIONAL_POOL) as string }
              : {}),
            ...(random() < 0.4
              ? {
                  metadata: pick(random, OPTIONAL_POOL) as Record<
                    string,
                    unknown
                  >,
                }
              : {}),
          });
          const outcome = refCommit(state, event, "2026-12-29T00:00:00.000Z");
          if (outcome.ok) {
            const emitted = emitter.emit(event);
            expect(stripTimestamp(emitted)).toEqual(
              stripTimestamp(outcome.returned),
            );
            expect(ISO_TIMESTAMP.test(emitted.timestamp)).toBe(true);
            state = outcome.state;
          } else {
            expect(() => emitter.emit(event)).toThrow();
          }
        }
        const snapshot = emitter.getTraces();
        expect(snapshot.map(stripTimestamp)).toEqual(
          state.traces.map(stripTimestamp),
        );
        for (const trace of snapshot)
          expect(ISO_TIMESTAMP.test(trace.timestamp)).toBe(true);
        steps++;
      }
    }
    expect(steps).toBe(240);
  });
});

function stripTraces(traces: readonly AuditEventTrace[]): AuditEventInput[] {
  return traces.map(stripTimestamp);
}

interface MockContext {
  readonly req: { readonly header: (name: string) => string | undefined };
  readonly json: (
    body: unknown,
    status: number,
    headers: Record<string, string>,
  ) => {
    readonly body: unknown;
    readonly status: number;
    readonly headers: Record<string, string>;
  };
}

function makeContext(requestId: string | undefined): MockContext {
  return {
    req: {
      header: (name: string) =>
        name === "x-request-id" ? requestId : undefined,
    },
    json: (body, status, headers) => ({ body, status, headers }),
  };
}

interface MockResponse {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string>;
}

function invoke(
  handler: ReturnType<typeof structuredErrorLogger>,
  err: Error,
  context: MockContext,
): MockResponse {
  return handler(err, context as never) as unknown as MockResponse;
}

function refLogLine(
  requestId: string,
  includeStack: boolean,
  stack: string,
  timestamp: string,
): Record<string, unknown> {
  return {
    level: "error",
    timestamp,
    requestId,
    status: 500,
    error: "internal_error",
    ...(includeStack ? { stack } : {}),
  };
}

describe("structured error logger independent reference model", () => {
  test("agrees on request-id grammar, log line whitelist and response contract", () => {
    const candidates: Array<string | undefined> = [
      undefined,
      "",
      "abc",
      "A.b_c~1-2",
      "a".repeat(128),
      "a".repeat(129),
      "bad id",
      "bad/id",
      "bad:id",
      "bad\u0000id",
      "中文",
      " leading",
      "trailing ",
      "-",
      "_",
      "~",
      ".",
    ];
    for (const includeStack of [false, true]) {
      const lines: string[] = [];
      const handler = structuredErrorLogger({
        includeStack,
        sink: (line) => lines.push(line),
      });
      const err = Object.assign(new Error("secret database password"), {
        status: 418,
        code: "SECRET_CODE",
        stack: "Error: secret stack frame",
      });

      for (const candidate of candidates) {
        lines.length = 0;
        const response = invoke(handler, err, makeContext(candidate));
        const valid = candidate !== undefined && VALID_ID.test(candidate);
        const requestId = valid ? candidate : undefined;
        expect(lines).toHaveLength(1);
        const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
        expect(typeof parsed["timestamp"]).toBe("string");
        expect(ISO_TIMESTAMP.test(String(parsed["timestamp"]))).toBe(true);
        if (requestId === undefined) {
          expect(UUID.test(String(parsed["requestId"]))).toBe(true);
        } else {
          expect(parsed["requestId"]).toBe(requestId);
        }
        const expected = refLogLine(
          String(parsed["requestId"]),
          includeStack,
          err.stack,
          String(parsed["timestamp"]),
        );
        expect(parsed).toEqual(expected);
        expect(JSON.stringify(parsed)).not.toContain(
          "secret database password",
        );
        expect(JSON.stringify(parsed)).not.toContain("SECRET_CODE");

        expect(response.status).toBe(500);
        expect(response.body).toEqual({
          error: "internal_error",
          requestId: parsed["requestId"],
        });
        expect(response.headers).toEqual({
          "x-request-id": String(parsed["requestId"]),
          "cache-control": "no-store",
        });
      }
    }
  });

  test("snapshots literal includeStack and sink once and survives a broken sink", () => {
    let reads = 0;
    const lines: string[] = [];
    const handler = structuredErrorLogger({
      get includeStack() {
        reads++;
        return true;
      },
      get sink() {
        return (line: string) => {
          lines.push(line);
          throw new Error("sink failure");
        };
      },
    } as never);
    expect(reads).toBe(1); // snapshotted at registration, not per error
    const first = invoke(handler, new Error("first"), makeContext("req-1"));
    const second = invoke(handler, new Error("second"), makeContext("bad id"));
    expect(reads).toBe(1);
    expect(lines).toHaveLength(2);
    expect(
      (JSON.parse(lines[0]!) as Record<string, unknown>)["stack"],
    ).toBeDefined();
    expect(first.status).toBe(500);
    expect(second.status).toBe(500);
    expect((second.body as Record<string, unknown>)["requestId"]).toMatch(UUID);

    const asyncHandler = structuredErrorLogger({
      sink: () => Promise.reject(new Error("async sink failure")),
    });
    const response = invoke(
      asyncHandler,
      new Error("boom"),
      makeContext("req-2"),
    );
    expect(response.status).toBe(500);

    const truthyLines: string[] = [];
    const truthyHandler = structuredErrorLogger({
      includeStack: "yes" as never,
      sink: (line) => truthyLines.push(line),
    });
    invoke(truthyHandler, new Error("no stack"), makeContext("req-3"));
    expect(
      (JSON.parse(truthyLines[0]!) as Record<string, unknown>)["stack"],
    ).toBeUndefined();
  });
});
