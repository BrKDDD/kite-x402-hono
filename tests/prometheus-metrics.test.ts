import { describe, it, expect } from "bun:test";
import { PrometheusMetricsExporter } from "../src/prometheus-metrics.js";

describe("PrometheusMetricsExporter", () => {
  it("tracks counters and produces OpenMetrics format output", () => {
    const exporter = new PrometheusMetricsExporter();
    exporter.incPaymentRequired();
    exporter.incPaymentRequired();
    exporter.incPaymentVerified(true);
    exporter.incPaymentVerified(false); // failure
    exporter.incPaymentSettled(10_000_000n, true);
    exporter.observeLatency(150);
    exporter.observeLatency(250);

    const text = exporter.toPrometheusString();
    expect(text).toContain("x402_payments_required_total 2");
    expect(text).toContain("x402_payments_verified_total 2");
    expect(text).toContain("x402_verification_failures_total 1");
    expect(text).toContain("x402_payments_settled_total 1");
    expect(text).toContain("x402_settled_volume_atomic_total 10000000");
    expect(text).toContain("x402_avg_latency_milliseconds 200.00");
  });

  it("exposes the duration sum in seconds and counts every observation including zero", () => {
    const exporter = new PrometheusMetricsExporter();
    exporter.observeLatency(0);
    exporter.observeLatency(1250.5);
    expect(() => exporter.observeLatency(-1)).toThrow();
    const lines = exporter.toPrometheusString().trimEnd().split("\n");
    expect(lines).toContain("# TYPE x402_facilitator_duration_seconds summary");
    expect(lines).toContain("x402_facilitator_duration_seconds_sum 1.2505");
    expect(lines).toContain("x402_facilitator_duration_seconds_count 2");
    expect(lines).toContain("x402_avg_latency_milliseconds 625.25");

    exporter.reset();
    const cleared = exporter.toPrometheusString().trimEnd().split("\n");
    expect(cleared).toContain("x402_facilitator_duration_seconds_sum 0");
    expect(cleared).toContain("x402_facilitator_duration_seconds_count 0");
  });

  it("rejects an observation that would overflow accumulated latency", () => {
    const exporter = new PrometheusMetricsExporter();
    exporter.incPaymentRequired();
    exporter.observeLatency(Number.MAX_VALUE);
    const before = exporter.getSnapshot();

    expect(() => exporter.observeLatency(Number.MAX_VALUE)).toThrow(/latency/i);
    expect(exporter.getSnapshot()).toEqual(before);
    expect(JSON.parse(JSON.stringify(before.averageLatencyMs))).toBe(
      Number.MAX_VALUE,
    );

    const text = exporter.toPrometheusString();
    expect(text).not.toContain("Infinity");
    expect(text).not.toContain("NaN");
    expect(text).toContain("x402_payments_required_total 1");
    expect(text).toContain("x402_facilitator_duration_seconds_count 1");

    // The rejected sample leaves the exporter usable for bounded observations.
    exporter.observeLatency(0);
    expect(exporter.getSnapshot().averageLatencyMs).toBe(Number.MAX_VALUE / 2);
  });

  it("keeps finite extreme latency totals in valid exposition form", () => {
    const exporter = new PrometheusMetricsExporter();
    exporter.observeLatency(Number.MAX_VALUE / 2);
    exporter.observeLatency(Number.MAX_VALUE / 2);
    const text = exporter.toPrometheusString();
    expect(text).not.toContain("Infinity");
    expect(text).not.toContain("null");
    expect(text).toContain("x402_facilitator_duration_seconds_count 2");
    expect(exporter.getSnapshot().averageLatencyMs).toBe(Number.MAX_VALUE / 2);
  });

  it("returns structured metrics snapshot", () => {
    const exporter = new PrometheusMetricsExporter();
    exporter.incPaymentSettled(500n, true);
    exporter.incPaymentSettled(0n, false);

    const snapshot = exporter.getSnapshot();
    expect(snapshot.paymentsSettledTotal).toBe(1);
    expect(snapshot.settleFailuresTotal).toBe(1);
    expect(snapshot.settledVolumeAtomic).toBe(500n);
  });

  it.each([1, "2"])(
    "rejects non-bigint amount %p before updating settlement metrics",
    (invalid) => {
      const exporter = new PrometheusMetricsExporter();
      exporter.incPaymentSettled(5n, true);
      const before = exporter.getSnapshot();
      for (const success of [true, false]) {
        // JavaScript consumers can call the exporter without TypeScript checks.
        expect(() =>
          exporter.incPaymentSettled(invalid as unknown as bigint, success),
        ).toThrow();
        expect(exporter.getSnapshot()).toEqual(before);
      }
      exporter.incPaymentSettled(3n, true);
      expect(exporter.getSnapshot().settledVolumeAtomic).toBe(8n);
    },
  );
});
