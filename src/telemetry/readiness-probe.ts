export interface ProbeResult {
  ready: boolean;
  checkedAt: number;
  details: Record<string, boolean>;
}

export class CachedReadinessProbe {
  private lastResult: { snapshot: ProbeResult; expiresAt: number } | null =
    null;
  private readonly ttlMs: number;

  constructor(ttlMs = 5000) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1)
      throw new Error("Invalid probe TTL");
    this.ttlMs = ttlMs;
  }

  /** Returns a fresh snapshot or null; expired readiness is never served. */
  public getCachedOrStale(): ProbeResult | null {
    if (!this.lastResult || performance.now() >= this.lastResult.expiresAt)
      return null;
    return structuredClone(this.lastResult.snapshot);
  }

  public recordStatus(
    ready: boolean,
    details: Record<string, boolean>,
  ): ProbeResult {
    const result: ProbeResult = {
      ready,
      checkedAt: Date.now(),
      details: { ...details },
    };
    // 先准备独立的缓存和返回副本；复制失败不能替换旧结果或延长其有效期。
    const snapshot = structuredClone(result);
    const response = structuredClone(snapshot);
    this.lastResult = {
      snapshot,
      expiresAt: performance.now() + this.ttlMs,
    };
    return response;
  }
}
