import { performance } from "node:perf_hooks";
import { tryParseAtomicAmount } from "../amount.js";

export interface CachedReceipt {
  receiptId: string;
  payer: string;
  /** Nonnegative atomic units; use bigint/string above the safe integer range. */
  amount: bigint | string | number;
  timestamp: number;
}

/**
 * Monotonic time source in milliseconds. The default is process uptime, which
 * is unaffected by NTP steps, VM migration, or manual wall-clock changes.
 * Callers may inject a source for deterministic tests; the cache still clamps
 * observed values so even an injected clock cannot move time backwards.
 */
export type MonotonicClock = () => number;

/** Local LRU storage of caller-verified receipts; not payment verification or durable replay protection. */
export class ReceiptMemoryCache {
  private cache = new Map<string, { data: CachedReceipt; expiresAt: number }>();
  private lastObservedMs = 0;

  constructor(
    private readonly defaultTtlMs = 300000,
    private readonly maxCapacity = 1000,
    private readonly clock: MonotonicClock = () => performance.now(),
  ) {
    if (
      !Number.isSafeInteger(defaultTtlMs) ||
      defaultTtlMs < 1 ||
      !Number.isSafeInteger(maxCapacity) ||
      maxCapacity < 1 ||
      typeof clock !== "function"
    )
      throw new Error("Invalid cache limits");
  }

  /**
   * Read the clock once and clamp it to the largest value this instance has
   * already seen. An entry that was observed as expired can never become live
   * again, even if the underlying source rewinds.
   */
  private monotonicNow(): number {
    const observed = this.clock();
    if (!Number.isFinite(observed) || observed < 0)
      throw new Error("Invalid monotonic clock");
    this.lastObservedMs = Math.max(this.lastObservedMs, observed);
    return this.lastObservedMs;
  }
  /** Validate the receipt snapshot and TTL before storing. */
  private validateEntry(
    receiptId: string,
    copy: CachedReceipt,
    ttlMs: number,
    now: number,
  ): void {
    if (
      // 字符串字段必须先验证类型，避免对象引用进入浅快照并挤掉合法回执。
      typeof receiptId !== "string" ||
      !receiptId ||
      receiptId.length > 512 ||
      copy.receiptId !== receiptId ||
      typeof copy.payer !== "string" ||
      !copy.payer ||
      copy.payer.length > 512 ||
      !Number.isSafeInteger(copy.timestamp) ||
      copy.timestamp < 0 ||
      !Number.isSafeInteger(ttlMs) ||
      ttlMs < 1 ||
      !Number.isFinite(now + ttlMs) ||
      tryParseAtomicAmount(copy.amount) === null
    )
      throw new Error("Invalid receipt or TTL");
  }
  public set(
    receiptId: string,
    data: CachedReceipt,
    ttlMs = this.defaultTtlMs,
  ): void {
    const now = this.monotonicNow();
    // Validate and store the same field snapshot.
    const copy: CachedReceipt = {
      receiptId: data.receiptId,
      payer: data.payer,
      amount: data.amount,
      timestamp: data.timestamp,
    };
    this.validateEntry(receiptId, copy, ttlMs, now);
    for (const [key, entry] of this.cache)
      if (entry.expiresAt <= now) this.cache.delete(key);
    this.cache.delete(receiptId);
    if (this.cache.size >= this.maxCapacity)
      this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(receiptId, { data: copy, expiresAt: now + ttlMs });
  }
  public get(receiptId: string): CachedReceipt | null {
    const entry = this.cache.get(receiptId);
    if (!entry) return null;
    if (entry.expiresAt <= this.monotonicNow()) {
      this.cache.delete(receiptId);
      return null;
    }
    this.cache.delete(receiptId);
    this.cache.set(receiptId, entry);
    return { ...entry.data };
  }
  public has(receiptId: string): boolean {
    return this.get(receiptId) !== null;
  }
}
export default ReceiptMemoryCache;
