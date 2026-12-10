import { expect, test } from "bun:test";
import { PrometheusMetricsExporter } from "../src/prometheus-metrics.js";

const invalidOutcomes: unknown[] = [
  "true",
  "false",
  1,
  0,
  -1,
  null,
  undefined,
  {},
  [],
  new Boolean(false),
  NaN,
  Infinity,
  () => false,
  Symbol("not-a-result"),
];

test("metrics_outcome_rejects_nonboolean_verification_without_counting", () => {
  const metrics = new PrometheusMetricsExporter();
  metrics.incPaymentVerified(true);
  const before = metrics.getSnapshot();
  // 收集全部输入结果再断言，原版反例也实际执行所有真值和假值变体。
  const results = invalidOutcomes.map((value) => {
    try {
      metrics.incPaymentVerified(value as boolean);
      return "accepted";
    } catch (error) {
      return error instanceof TypeError ? error.message : "other error";
    }
  });
  expect(results).toEqual(
    invalidOutcomes.map(() => "Verification result must be a boolean"),
  );
  expect(metrics.getSnapshot()).toEqual(before);
});

test("metrics_outcome_rejects_nonboolean_settlement_without_counting_volume", () => {
  const metrics = new PrometheusMetricsExporter();
  metrics.incPaymentSettled(7n, true);
  const before = metrics.getSnapshot();
  const results = invalidOutcomes.map((value) => {
    try {
      metrics.incPaymentSettled(11n, value as boolean);
      return "accepted";
    } catch (error) {
      return error instanceof TypeError ? error.message : "other error";
    }
  });
  expect(results).toEqual(
    invalidOutcomes.map(() => "Settlement result must be a boolean"),
  );
  expect(metrics.getSnapshot()).toEqual(before);
});

test("metrics_outcome_preserves_boolean_verification_attempt_semantics", () => {
  const metrics = new PrometheusMetricsExporter();
  metrics.incPaymentRequired();
  metrics.incPaymentRequired();
  metrics.incPaymentVerified(true);
  metrics.incPaymentVerified(false);
  expect(metrics.getSnapshot()).toEqual({
    paymentsRequiredTotal: 2,
    paymentsVerifiedTotal: 2,
    paymentsSettledTotal: 0,
    settledVolumeAtomic: 0n,
    verifyFailuresTotal: 1,
    settleFailuresTotal: 0,
    averageLatencyMs: 0,
  });
});

test("metrics_outcome_preserves_settlement_failures_zero_and_large_atomic_values", () => {
  const metrics = new PrometheusMetricsExporter();
  const large = 1n << 200n;
  metrics.incPaymentSettled(7n, true);
  metrics.incPaymentSettled(11n, false);
  metrics.incPaymentSettled(0n, true);
  metrics.incPaymentSettled(large, true);
  const snapshot = metrics.getSnapshot();
  expect(snapshot.paymentsSettledTotal).toBe(3);
  expect(snapshot.settleFailuresTotal).toBe(1);
  expect(snapshot.settledVolumeAtomic).toBe(large + 7n);
  expect(metrics.toPrometheusString().split("\n")).toContain(
    `x402_settled_volume_atomic_total ${large + 7n}`,
  );
});

test("metrics_outcome_keeps_amount_and_latency_validation_atomic", () => {
  const metrics = new PrometheusMetricsExporter();
  metrics.incPaymentSettled(3n, true);
  const before = metrics.getSnapshot();
  for (const amount of [7, "7", NaN, -1n]) {
    for (const success of [true, false]) {
      expect(() =>
        metrics.incPaymentSettled(amount as bigint, success),
      ).toThrow();
      expect(metrics.getSnapshot()).toEqual(before);
    }
  }
  for (const latency of [NaN, Infinity, -1]) {
    expect(() => metrics.observeLatency(latency)).toThrow();
    expect(metrics.getSnapshot()).toEqual(before);
  }
  metrics.observeLatency(0);
  metrics.observeLatency(125.5);
  metrics.observeLatency(4.5);
  expect(metrics.getSnapshot().averageLatencyMs).toBe(130 / 3);
  expect(metrics.toPrometheusString()).toContain(
    "x402_avg_latency_milliseconds 43.33\n",
  );
});

test("metrics_outcome_reset_keeps_snapshots_and_exported_text_consistent", () => {
  const metrics = new PrometheusMetricsExporter();
  metrics.incPaymentRequired();
  metrics.incPaymentVerified(true);
  metrics.incPaymentVerified(false);
  metrics.incPaymentSettled(5n, true);
  metrics.incPaymentSettled(9n, false);
  metrics.observeLatency(150);
  metrics.observeLatency(250);
  const copy = metrics.getSnapshot();
  copy.settledVolumeAtomic = 999n;
  copy.paymentsVerifiedTotal = 999;
  expect(metrics.getSnapshot().settledVolumeAtomic).toBe(5n);
  expect(metrics.getSnapshot().paymentsVerifiedTotal).toBe(2);
  metrics.reset();
  expect(metrics.getSnapshot()).toEqual({
    paymentsRequiredTotal: 0,
    paymentsVerifiedTotal: 0,
    paymentsSettledTotal: 0,
    settledVolumeAtomic: 0n,
    verifyFailuresTotal: 0,
    settleFailuresTotal: 0,
    averageLatencyMs: 0,
  });
  const lines = metrics.toPrometheusString().trimEnd().split("\n");
  expect(lines).toContain("x402_payments_settled_total 0");
  expect(lines).toContain("x402_verification_failures_total 0");
  expect(lines).toContain("x402_facilitator_duration_seconds_sum 0");
  expect(lines).toContain("x402_facilitator_duration_seconds_count 0");
  metrics.incPaymentSettled(2n, true);
  expect(metrics.getSnapshot().settledVolumeAtomic).toBe(2n);
});
