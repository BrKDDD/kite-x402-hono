import { expect, test } from "bun:test";
import { AuditTraceEmitter } from "../src/audit-trace-emitter.js";

test("rejects empty traceId and negative or non-finite latencyMs without recording traces", () => {
  const emitter = new AuditTraceEmitter(10);

  for (const invalidId of ["", "   "]) {
    expect(() =>
      emitter.emit({
        traceId: invalidId,
        eventType: "PAYMENT_AUTH",
        latencyMs: 5,
      }),
    ).toThrow(/traceId/i);
  }

  for (const invalidLatency of [-1, -0.01, NaN, Infinity, -Infinity]) {
    expect(() =>
      emitter.emit({
        traceId: "trace-valid",
        eventType: "PAYMENT_AUTH",
        latencyMs: invalidLatency,
      }),
    ).toThrow(/latency/i);
  }

  expect(emitter.getTraces()).toHaveLength(0);

  const zeroLatency = emitter.emit({
    traceId: "trace-zero",
    eventType: "PAYMENT_SETTLED",
    latencyMs: 0,
  });
  expect(zeroLatency.latencyMs).toBe(0);
  expect(emitter.getTraces()).toHaveLength(1);
});

test("invalid audit event types cannot evict an existing trace", () => {
  const emitter = new AuditTraceEmitter(1);
  const existing = emitter.emit({
    traceId: "existing",
    eventType: "PAYMENT_SETTLED",
    latencyMs: 5,
  });
  const fields = { traceId: "incoming", latencyMs: 0 };
  for (const input of [
    fields,
    ...[
      undefined,
      null,
      1,
      true,
      "",
      "PAYMENT_UNKNOWN",
      "payment_auth",
      "PAYMENT_AUTH ",
      ["PAYMENT_AUTH"],
      { type: "AUTH_FAILED" },
    ].map((eventType) => ({ ...fields, eventType })),
  ]) {
    // Simulate untyped callers of the published JavaScript API.
    expect(() =>
      emitter.emit(input as Parameters<typeof emitter.emit>[0]),
    ).toThrow("Invalid eventType");
    expect(emitter.getTraces()).toEqual([existing]);
  }
});

test("all declared audit event types survive snapshot and retention", () => {
  const emitter = new AuditTraceEmitter();
  const types = [
    "PAYMENT_AUTH",
    "PAYMENT_VERIFIED",
    "PAYMENT_SETTLED",
    "AUTH_FAILED",
  ] as const;
  for (const eventType of types) {
    const trace = emitter.emit({ traceId: eventType, eventType, latencyMs: 0 });
    expect(trace.eventType).toBe(eventType);
  }
  expect(emitter.getTraces().map((trace) => trace.eventType)).toEqual([
    ...types,
  ]);
});

test("isolates returned trace metadata from caller mutations", () => {
  const emitter = new AuditTraceEmitter(10);
  const metadata: Record<string, string> = { tier: "standard" };
  const emitted = emitter.emit({
    traceId: "trace-iso",
    eventType: "PAYMENT_VERIFIED",
    latencyMs: 12,
    metadata,
  });

  metadata.tier = "tampered-input";
  expect(emitted.metadata?.tier).toBe("standard");

  emitted.metadata!.tier = "tampered-output";
  expect(emitter.getTraces()[0]?.metadata?.tier).toBe("standard");
});
