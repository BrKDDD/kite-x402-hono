/**
 * Prometheus OpenMetrics Exporter for x402 payment wrappers.
 * Exposes standardized observability counters, volume metrics, and latency stats.
 */

export interface MetricsSnapshot {
  paymentsRequiredTotal: number;
  paymentsVerifiedTotal: number;
  paymentsSettledTotal: number;
  settledVolumeAtomic: bigint;
  verifyFailuresTotal: number;
  settleFailuresTotal: number;
  averageLatencyMs: number;
}

export class PrometheusMetricsExporter {
  private paymentsRequired = 0;
  private paymentsVerified = 0;
  private paymentsSettled = 0;
  private settledVolume = 0n;
  private verifyFailures = 0;
  private settleFailures = 0;
  private totalLatencyMs = 0;
  private latencyObservations = 0;

  public incPaymentRequired(): void {
    this.paymentsRequired += 1;
  }

  public incPaymentVerified(success: boolean): void {
    // 外部JSON的字符串或对象真值不能代替明确结果，校验失败时不增加观测次数。
    if (typeof success !== "boolean")
      throw new TypeError("Verification result must be a boolean");
    this.paymentsVerified += 1;
    if (!success) {
      this.verifyFailures += 1;
    }
  }

  public incPaymentSettled(amountAtomic: bigint, success: boolean): void {
    if (typeof amountAtomic !== "bigint")
      throw new TypeError("Settled volume must be a bigint");
    if (amountAtomic < 0n) throw new Error("Negative settled volume");
    // 金额与结果都合法后才能改计数，避免异常结果污染成功数、失败数或累计量。
    if (typeof success !== "boolean")
      throw new TypeError("Settlement result must be a boolean");
    if (success) {
      this.paymentsSettled += 1;
      this.settledVolume += amountAtomic;
    } else {
      this.settleFailures += 1;
    }
  }

  public observeLatency(latencyMs: number): void {
    if (!Number.isFinite(latencyMs) || latencyMs < 0)
      throw new Error("Invalid latency");
    const totalLatencyMs = this.totalLatencyMs + latencyMs;
    // 累加溢出会让平均值和 duration sum 永久变为 Infinity，须先于计数拒绝。
    if (!Number.isFinite(totalLatencyMs)) throw new Error("Invalid latency");
    this.totalLatencyMs = totalLatencyMs;
    this.latencyObservations += 1;
  }

  /**
   * Generates standard Prometheus text-format string.
   */
  public toPrometheusString(): string {
    const avgLatency =
      this.latencyObservations > 0
        ? this.totalLatencyMs / this.latencyObservations
        : 0;

    return (
      [
        "# HELP x402_payments_required_total Total 402 Payment Required challenges prompted",
        "# TYPE x402_payments_required_total counter",
        `x402_payments_required_total ${this.paymentsRequired}`,
        "# HELP x402_payments_verified_total Total payment verification attempts",
        "# TYPE x402_payments_verified_total counter",
        `x402_payments_verified_total ${this.paymentsVerified}`,
        "# HELP x402_payments_settled_total Total successfully settled payments",
        "# TYPE x402_payments_settled_total counter",
        `x402_payments_settled_total ${this.paymentsSettled}`,
        "# HELP x402_settled_volume_atomic_total Total settled volume in atomic units",
        "# TYPE x402_settled_volume_atomic_total counter",
        `x402_settled_volume_atomic_total ${this.settledVolume.toString()}`,
        "# HELP x402_verification_failures_total Total verification failures",
        "# TYPE x402_verification_failures_total counter",
        `x402_verification_failures_total ${this.verifyFailures}`,
        "# HELP x402_settlement_failures_total Total settlement failures",
        "# TYPE x402_settlement_failures_total counter",
        `x402_settlement_failures_total ${this.settleFailures}`,
        "# HELP x402_avg_latency_milliseconds Average latency of facilitator operations",
        "# TYPE x402_avg_latency_milliseconds gauge",
        `x402_avg_latency_milliseconds ${avgLatency.toFixed(2)}`,
        "# HELP x402_facilitator_duration_seconds Observed facilitator operation durations in seconds",
        "# TYPE x402_facilitator_duration_seconds summary",
        `x402_facilitator_duration_seconds_sum ${this.totalLatencyMs / 1000}`,
        `x402_facilitator_duration_seconds_count ${this.latencyObservations}`,
      ].join("\n") + "\n"
    );
  }

  public getSnapshot(): MetricsSnapshot {
    return {
      paymentsRequiredTotal: this.paymentsRequired,
      paymentsVerifiedTotal: this.paymentsVerified,
      paymentsSettledTotal: this.paymentsSettled,
      settledVolumeAtomic: this.settledVolume,
      verifyFailuresTotal: this.verifyFailures,
      settleFailuresTotal: this.settleFailures,
      averageLatencyMs:
        this.latencyObservations > 0
          ? this.totalLatencyMs / this.latencyObservations
          : 0,
    };
  }

  public reset(): void {
    this.paymentsRequired = 0;
    this.paymentsVerified = 0;
    this.paymentsSettled = 0;
    this.settledVolume = 0n;
    this.verifyFailures = 0;
    this.settleFailures = 0;
    this.totalLatencyMs = 0;
    this.latencyObservations = 0;
  }
}

/**
 * Self-checking edge-case assertions for the exporter. Keeps the invariants
 * covered without altering runtime behavior.
 */
export function assertPrometheusMetricsEdgeCases(): void {
  const exporter = new PrometheusMetricsExporter();

  // Invalid verification results must not mutate counters.
  let threw = false;
  try {
    exporter.incPaymentVerified("true" as unknown as boolean);
  } catch (error) {
    threw = error instanceof TypeError;
  }
  if (!threw) throw new Error("Expected non-boolean verification to throw");
  if (exporter.getSnapshot().paymentsVerifiedTotal !== 0)
    throw new Error("Invalid verification must not increment counters");

  // Negative and non-bigint settled volume must be rejected.
  threw = false;
  try {
    exporter.incPaymentSettled(-1n, true);
  } catch {
    threw = true;
  }
  if (!threw) throw new Error("Expected negative settled volume to throw");

  threw = false;
  try {
    exporter.incPaymentSettled(1 as unknown as bigint, true);
  } catch (error) {
    threw = error instanceof TypeError;
  }
  if (!threw) throw new Error("Expected non-bigint settled volume to throw");

  // Successful settlement accumulates volume; failed settlement only counts failures.
  exporter.incPaymentSettled(250n, true);
  exporter.incPaymentSettled(100n, false);
  const snapshot = exporter.getSnapshot();
  if (snapshot.paymentsSettledTotal !== 1 || snapshot.settledVolumeAtomic !== 250n)
    throw new Error("Successful settlement must accumulate volume");
  if (snapshot.settleFailuresTotal !== 1)
    throw new Error("Failed settlement must increment failure counter");

  // Invalid latency values must be rejected.
  threw = false;
  try {
    exporter.observeLatency(Number.NaN);
  } catch {
    threw = true;
  }
  if (!threw) throw new Error("Expected NaN latency to throw");

  exporter.reset();
  const cleared = exporter.getSnapshot();
  if (cleared.paymentsSettledTotal !== 0 || cleared.settledVolumeAtomic !== 0n)
    throw new Error("reset() must clear all counters");
}
