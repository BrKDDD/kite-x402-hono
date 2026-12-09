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
interface ReceiptCacheEntry {
  key: string;
  data: CachedReceipt;
  expiresAt: number;
  heapIndex: number;
}

export class ReceiptMemoryCache {
  private cache = new Map<string, ReceiptCacheEntry>();
  // LRU 顺序与到期顺序独立；每条活记录只保留一个索引节点，覆盖时不积累失效节点。
  private expirations: ReceiptCacheEntry[] = [];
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
  private swapExpiry(a: number, b: number): void {
    const left = this.expirations[a]!;
    const right = this.expirations[b]!;
    this.expirations[a] = right;
    this.expirations[b] = left;
    right.heapIndex = a;
    left.heapIndex = b;
  }

  private siftUp(index: number): void {
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (
        this.expirations[parent]!.expiresAt <=
        this.expirations[index]!.expiresAt
      )
        break;
      this.swapExpiry(parent, index);
      index = parent;
    }
  }

  private siftDown(index: number): void {
    while (index * 2 + 1 < this.expirations.length) {
      let child = index * 2 + 1;
      if (
        child + 1 < this.expirations.length &&
        this.expirations[child + 1]!.expiresAt <
          this.expirations[child]!.expiresAt
      )
        child++;
      if (
        this.expirations[index]!.expiresAt <= this.expirations[child]!.expiresAt
      )
        break;
      this.swapExpiry(index, child);
      index = child;
    }
  }

  private remove(entry: ReceiptCacheEntry | undefined): void {
    if (!entry) return;
    this.cache.delete(entry.key);
    const index = entry.heapIndex;
    const last = this.expirations.pop()!;
    if (last !== entry) {
      this.expirations[index] = last;
      last.heapIndex = index;
      // 删除任意 LRU/过期节点后，尾节点可能需要向上或向下恢复到期顺序。
      if (
        index > 0 &&
        last.expiresAt < this.expirations[(index - 1) >>> 1]!.expiresAt
      )
        this.siftUp(index);
      else this.siftDown(index);
    }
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
    if (
      !receiptId ||
      receiptId.length > 512 ||
      copy.receiptId !== receiptId ||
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
    // 校验通过后才清理；全部到期回执仍先于有效 LRU 被回收，但不再逐项扫描活记录。
    while (this.expirations[0] && this.expirations[0].expiresAt <= now)
      this.remove(this.expirations[0]);
    this.remove(this.cache.get(receiptId));
    if (this.cache.size >= this.maxCapacity)
      this.remove(this.cache.values().next().value);
    const entry: ReceiptCacheEntry = {
      key: receiptId,
      data: copy,
      expiresAt: now + ttlMs,
      heapIndex: this.expirations.length,
    };
    this.cache.set(receiptId, entry);
    this.expirations.push(entry);
    this.siftUp(entry.heapIndex);
  }
  public get(receiptId: string): CachedReceipt | null {
    const entry = this.cache.get(receiptId);
    if (!entry) return null;
    if (entry.expiresAt <= this.monotonicNow()) {
      this.remove(entry);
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
