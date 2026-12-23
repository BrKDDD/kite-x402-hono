import { expect, test } from "bun:test";
import { PrometheusMetricsExporter } from "../src/prometheus-metrics.js";

test("invalid metrics leave counters intact and reset clears settlement totals", () => {
  const exporter = new PrometheusMetricsExporter();
  const empty = exporter.getSnapshot();
  expect(() =>
    exporter.incPaymentVerified("true" as unknown as boolean),
  ).toThrow(TypeError);
  expect(() => exporter.incPaymentSettled(-1n, true)).toThrow(
    "Negative settled volume",
  );
  expect(() =>
    exporter.incPaymentSettled(1 as unknown as bigint, true),
  ).toThrow(TypeError);
  expect(() => exporter.observeLatency(NaN)).toThrow();
  expect(exporter.getSnapshot()).toEqual(empty);
  exporter.incPaymentSettled(250n, true);
  exporter.incPaymentSettled(100n, false);
  expect(exporter.getSnapshot()).toMatchObject({
    paymentsSettledTotal: 1,
    settledVolumeAtomic: 250n,
    settleFailuresTotal: 1,
  });
  exporter.reset();
  expect(exporter.getSnapshot()).toEqual(empty);
});
