export interface CachedAuthEntry {
  payerAddress: string;
  scheme: string;
  verifiedAt: number;
  expiresAt: number;
}

export class PaymentAuthCache {
  private cache = new Map<string, CachedAuthEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private lastObservedMs: number | undefined;

  constructor(ttlMs = 60000, maxEntries = 5000) {
    if (
      !Number.isSafeInteger(ttlMs) ||
      ttlMs < 1 ||
      !Number.isSafeInteger(maxEntries) ||
      maxEntries < 1
    )
      throw new Error("Invalid cache limits");
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  private now(): number {
    const observed = Date.now();
    if (!Number.isFinite(observed) || observed < 0)
      throw new Error("Invalid auth cache clock");
    this.lastObservedMs =
      this.lastObservedMs === undefined
        ? observed
        : Math.max(this.lastObservedMs, observed);
    return this.lastObservedMs;
  }

  public get(paymentKey: string): CachedAuthEntry | null {
    if (typeof paymentKey !== "string") return null;
    const now = this.now();
    const entry = this.cache.get(paymentKey);
    if (!entry) return null;

    if (now >= entry.expiresAt) {
      this.cache.delete(paymentKey);
      return null;
    }
    this.cache.delete(paymentKey);
    this.cache.set(paymentKey, entry);
    return { ...entry };
  }

  public set(paymentKey: string, payerAddress: string, scheme = "x402"): void {
    if (
      typeof paymentKey !== "string" ||
      typeof payerAddress !== "string" ||
      typeof scheme !== "string"
    )
      throw new Error("Invalid auth cache entry");
    const now = this.now();
    const expiresAt = now + this.ttlMs;
    if (!Number.isSafeInteger(expiresAt))
      throw new Error("Invalid cache expiry");
    this.cache.delete(paymentKey);
    // 仅在容量压力下扫描过期项，不能让已过期的 LRU 尾部挤掉有效授权。
    if (this.cache.size >= this.maxEntries) {
      for (const [key, entry] of this.cache)
        if (entry.expiresAt <= now) this.cache.delete(key);
    }
    if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      // 空字符串也是有效缓存键，只有 undefined 表示迭代器中没有可淘汰项。
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }

    this.cache.set(paymentKey, {
      payerAddress,
      scheme,
      verifiedAt: now,
      expiresAt,
    });
  }

  public size(): number {
    return this.cache.size;
  }
}
