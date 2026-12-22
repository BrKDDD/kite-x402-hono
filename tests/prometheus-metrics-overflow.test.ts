import { expect, test } from "bun:test";
import { PrometheusMetricsExporter } from "../src/prometheus-metrics.js";

test("rejects a latency sample that would overflow the accumulated total", () => {
  const exporter = new PrometheusMetricsExporter();
  exporter.observeLatency(Number.MAX_VALUE);
  const before = exporter.getSnapshot();
  const textBefore = exporter.toPrometheusString();

  expect(() => exporter.observeLatency(Number.MAX_VALUE)).toThrow(
    "Invalid latency",
  );
  expect(exporter.getSnapshot()).toEqual(before);
  expect(exporter.toPrometheusString()).toBe(textBefore);
  expect(Number.isFinite(exporter.getSnapshot().averageLatencyMs)).toBe(true);

  exporter.observeLatency(0);
  expect(exporter.getSnapshot().averageLatencyMs).toBe(Number.MAX_VALUE / 2);
  expect(exporter.toPrometheusString()).toContain(
    "x402_facilitator_duration_seconds_count 2",
  );
});

test("retains finite extreme totals within the representable range", () => {
  const exporter = new PrometheusMetricsExporter();
  exporter.observeLatency(Number.MAX_VALUE / 2);
  exporter.observeLatency(Number.MAX_VALUE / 2);

  const snapshot = exporter.getSnapshot();
  expect(snapshot.averageLatencyMs).toBe(Number.MAX_VALUE / 2);
  expect(exporter.toPrometheusString()).toContain(
    "x402_facilitator_duration_seconds_count 2",
  );
  expect(Number.isFinite(snapshot.averageLatencyMs)).toBe(true);
});
