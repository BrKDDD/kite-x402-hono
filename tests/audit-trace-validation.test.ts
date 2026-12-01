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
