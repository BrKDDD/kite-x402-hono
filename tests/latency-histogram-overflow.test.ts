import { expect, test } from "bun:test";
import { LatencyHistogram } from "../src/telemetry/latency-histogram.js";

test("rejects a sample that would overflow the accumulated latency total", () => {
  const histogram = new LatencyHistogram();
  histogram.record(Number.MAX_VALUE);
  const before = histogram.getStats();

  expect(() => histogram.record(Number.MAX_VALUE)).toThrow("Invalid duration");
  expect(histogram.getStats()).toEqual(before);
  expect(Number.isFinite(histogram.getStats().averageMs)).toBe(true);

  histogram.record(0);
  expect(histogram.getStats().totalCount).toBe(2);
  expect(histogram.getStats().averageMs).toBe(Number.MAX_VALUE / 2);
});

test("retains finite extreme totals within the representable range", () => {
  const histogram = new LatencyHistogram();
  histogram.record(Number.MAX_VALUE / 2);
  histogram.record(Number.MAX_VALUE / 2);

  const stats = histogram.getStats();
  expect(stats.totalCount).toBe(2);
  expect(stats.averageMs).toBe(Number.MAX_VALUE / 2);
  expect(stats.overflowCount).toBe(2);
  expect(JSON.stringify(stats)).not.toContain("null");
});
