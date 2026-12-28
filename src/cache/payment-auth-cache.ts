/**
 * A verified payment authorization stored in the in-memory auth cache.
 */
export interface CachedAuthEntry {
  /** Address of the payer whose payment was verified. */
  payerAddress: string;
  /** Payment scheme used for verification (e.g. "x402"). */
  scheme: string;
  /** Monotonic timestamp (ms) at which the payment was verified. */
  verifiedAt: number;
  /** Monotonic timestamp (ms) at which this entry expires. */
  expiresAt: number;
}

/**
 * In-memory LRU cache of verified payment authorizations.
 *
 * Entries expire after `ttlMs` and are evicted least-recently-used first when
 * the cache reaches `maxEntries`. Expired entries are purged opportunistically
 * under capacity pressure so stale entries cannot displace still-valid ones.
 *
 * All timestamps come from a monotonic view of `Date.now()`, so a backward
 * clock jump cannot extend an entry's lifetime.
 */
export class PaymentAuthCache {
  private cache = new Map<string, CachedAuthEntry>();
  // Fixed TTL and a nondecreasing clock make write order expiry order.
  // A hit changes LRU order only, while a replacement renews both positions.
  private readonly expiryOrder = new Set<string>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private lastObservedMs: number | undefined;

  /**
   * @param ttlMs Entry lifetime in milliseconds. Must be a positive safe integer.
   * @param maxEntries Maximum number of entries retained. Must be a positive safe integer.
   * @throws Error if either limit is invalid.
   */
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

  /**
   * Returns the current monotonic timestamp, never moving backwards.
   * @throws Error if the system clock reports an invalid value.
   */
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

  private remove(key: string): void {
    this.cache.delete(key);
    this.expiryOrder.delete(key);
  }

  /**
   * Looks up a cached authorization by payment key.
   *
   * A hit refreshes the entry's LRU position and returns a defensive copy.
   * Expired entries are removed and reported as a miss.
   *
   * @param paymentKey Cache key identifying the payment.
   * @returns A copy of the cached entry, or `null` when missing or expired.
   */
  public get(paymentKey: string): CachedAuthEntry | null {
    if (typeof paymentKey !== "string") return null;
    const now = this.now();
    const entry = this.cache.get(paymentKey);
    if (!entry) return null;

    if (now >= entry.expiresAt) {
      this.remove(paymentKey);
      return null;
    }
    this.cache.delete(paymentKey);
    this.cache.set(paymentKey, entry);
    return { ...entry };
  }

  /**
   * Stores a verified authorization for the configured TTL.
   *
   * Re-inserting an existing key replaces the entry and marks it most recently
   * used. When at capacity, expired entries are purged before the least recently
   * used entry is evicted.
   *
   * @param paymentKey Cache key identifying the payment.
   * @param payerAddress Address of the payer whose payment was verified.
   * @param scheme Payment scheme used for verification.
   * @throws Error if any argument is not a string or expiry cannot be represented.
   */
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
    this.remove(paymentKey);
    if (this.cache.size >= this.maxEntries) {
      for (const key of this.expiryOrder) {
        if (this.cache.get(key)!.expiresAt > now) break;
        this.remove(key);
      }
    }
    if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      // 空字符串也是有效缓存键，只有 undefined 表示迭代器中没有可淘汰项。
      if (oldestKey !== undefined) this.remove(oldestKey);
    }

    this.expiryOrder.add(paymentKey);
    this.cache.set(paymentKey, {
      payerAddress,
      scheme,
      verifiedAt: now,
      expiresAt,
    });
  }

  /**
   * Returns the number of entries currently retained, including expired entries
   * that have not yet been purged.
   */
  public size(): number {
    return this.cache.size;
  }
}
