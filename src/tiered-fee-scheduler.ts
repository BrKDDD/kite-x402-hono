/**
 * Tiered Fee Scheduler and Volume Discount Engine for x402 payment wrappers.
 * Calculates dynamic fee adjustments and discounts based on caller historical volume or tier status.
 */

export interface FeeTier {
  name: string;
  minCumulativeVolumeAtomic: bigint;
  discountBps: number; // Basis points (e.g., 500 = 5%, 2000 = 20%)
}

export interface ClientVolumeRecord {
  clientAddress: string;
  cumulativeVolumeAtomic: bigint;
  txCount: number;
  lastUpdatedMs: number;
}

export interface TierEvaluation {
  clientAddress: string;
  tierName: string;
  baseAmountAtomic: bigint;
  discountBps: number;
  discountAtomic: bigint;
  finalAmountAtomic: bigint;
  cumulativeVolumeAtomic: bigint;
}

export interface TieredFeeSchedulerOptions {
  tiers?: FeeTier[];
  epochTtlMs?: number; // Volume reset period (default: 30 days)
}

export const DEFAULT_FEE_TIERS: FeeTier[] = [
  { name: "Standard", minCumulativeVolumeAtomic: 0n, discountBps: 0 },
  { name: "Bronze", minCumulativeVolumeAtomic: 10_000_000n, discountBps: 500 }, // $10 -> 5% off
  { name: "Silver", minCumulativeVolumeAtomic: 50_000_000n, discountBps: 1000 }, // $50 -> 10% off
  { name: "Gold", minCumulativeVolumeAtomic: 200_000_000n, discountBps: 1500 }, // $200 -> 15% off
  { name: "VIP", minCumulativeVolumeAtomic: 1_000_000_000n, discountBps: 2500 }, // $1000 -> 25% off
];

function clientKey(clientAddress: unknown): string | null {
  // Only a primitive, unpadded string can name a client. Boxed strings and
  // objects with toLowerCase() would otherwise credit or read another client's
  // volume, and a number throws a TypeError instead of a stable rejection.
  // Leading or trailing whitespace is kept by toLowerCase(), so a padded
  // address is stored as a different client and its discount is lost.
  if (typeof clientAddress !== "string") return null;
  if (clientAddress.length === 0 || clientAddress.trim() !== clientAddress)
    return null;
  return clientAddress.toLowerCase();
}

function requireClientKey(clientAddress: unknown): string {
  if (!clientAddress) throw new Error("Missing client");
  const key = clientKey(clientAddress);
  if (key === null) {
    if (typeof clientAddress !== "string")
      throw new Error("Client address must be a string");
    throw new Error("Invalid client address");
  }
  return key;
}

export class TieredFeeScheduler {
  private tiers: FeeTier[];
  private epochTtlMs: number;
  // 按最近成功记账的单调时间排列；读取不续期，更新客户时移动到末尾。
  private clientVolumes: Map<string, ClientVolumeRecord> = new Map();
  private lastObservedNow = Number.NEGATIVE_INFINITY;

  constructor(options: TieredFeeSchedulerOptions = {}) {
    this.epochTtlMs = options.epochTtlMs ?? 30 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(this.epochTtlMs) || this.epochTtlMs <= 0)
      throw new Error("Invalid volume TTL");
    // 阈值也使用同一份快照校验和排序，避免 getter 在校验后替换 bigint。
    const unsortedTiers = (options.tiers ?? DEFAULT_FEE_TIERS).map((tier) => ({
      ...tier,
    }));
    for (const tier of unsortedTiers)
      if (
        typeof tier.minCumulativeVolumeAtomic !== "bigint" ||
        tier.minCumulativeVolumeAtomic < 0n ||
        !Number.isInteger(tier.discountBps) ||
        tier.discountBps < 0 ||
        tier.discountBps > 10000
      )
        throw new Error("Invalid fee tier");
    // Sort descending by minCumulativeVolumeAtomic for waterfall evaluation
    this.tiers = unsortedTiers.sort((a, b) =>
      b.minCumulativeVolumeAtomic > a.minCumulativeVolumeAtomic
        ? 1
        : b.minCumulativeVolumeAtomic < a.minCumulativeVolumeAtomic
          ? -1
          : 0,
    );
  }

  private currentNow(): number {
    const observed = Date.now();
    if (!Number.isFinite(observed))
      throw new Error("Invalid fee scheduler clock");
    this.lastObservedNow = Math.max(this.lastObservedNow, observed);
    return this.lastObservedNow;
  }

  /**
   * Records a settled payment for a client.
   */
  public recordPayment(
    clientAddress: string,
    settledAmountAtomic: bigint,
  ): ClientVolumeRecord {
    const key = requireClientKey(clientAddress);
    // JavaScript 调用方也必须满足 bigint 契约，避免把可转换值写入累计账目。
    if (typeof settledAmountAtomic !== "bigint")
      throw new Error("Settled amount must be a bigint");
    if (settledAmountAtomic < 0n) throw new Error("Negative settled amount");
    const now = this.currentNow();
    for (const [id, r] of this.clientVolumes) {
      // 最旧记录仍存活时，其后也都未过期；沿用原减法和严格大于的边界。
      if (!(now - r.lastUpdatedMs > this.epochTtlMs)) break;
      this.clientVolumes.delete(id);
    }
    if (!this.clientVolumes.has(key) && this.clientVolumes.size >= 10000)
      throw new Error("Client capacity reached");
    let record = this.clientVolumes.get(key);

    if (!record || now - record.lastUpdatedMs > this.epochTtlMs) {
      record = {
        clientAddress: key,
        cumulativeVolumeAtomic: settledAmountAtomic,
        txCount: 1,
        lastUpdatedMs: now,
      };
    } else {
      record.cumulativeVolumeAtomic += settledAmountAtomic;
      record.txCount += 1;
      record.lastUpdatedMs = now;
    }

    // currentNow不会倒退；先移除旧位置，保证更新后的时间与Map顺序始终一致。
    this.clientVolumes.delete(key);
    this.clientVolumes.set(key, record);
    return { ...record };
  }

  /**
   * Evaluates the active tier and computes the discounted payment price.
   */
  public calculateFee(
    clientAddress: string,
    baseAmountAtomic: bigint,
  ): TierEvaluation {
    const key = requireClientKey(clientAddress);
    const activeVolume =
      this.getActiveRecord(key)?.cumulativeVolumeAtomic ?? 0n;

    if (typeof baseAmountAtomic !== "bigint")
      throw new Error("Fee amount must be a bigint");
    if (baseAmountAtomic < 0n) throw new Error("Negative fee");
    // Find the matching tier
    let activeTier: FeeTier = {
      name: "Standard",
      minCumulativeVolumeAtomic: 0n,
      discountBps: 0,
    };
    for (const tier of this.tiers) {
      if (activeVolume >= tier.minCumulativeVolumeAtomic) {
        activeTier = tier;
        break;
      }
    }

    const discountAtomic =
      (baseAmountAtomic * BigInt(activeTier.discountBps)) / 10000n;
    const finalAmountAtomic = baseAmountAtomic - discountAtomic;

    return {
      clientAddress: key,
      tierName: activeTier.name,
      baseAmountAtomic,
      discountBps: activeTier.discountBps,
      discountAtomic,
      finalAmountAtomic,
      cumulativeVolumeAtomic: activeVolume,
    };
  }

  /**
   * Returns a snapshot of the client record while its volume is active.
   */
  public getClientRecord(
    clientAddress: string,
  ): ClientVolumeRecord | undefined {
    const key = clientKey(clientAddress);
    if (key === null) return undefined;
    const record = this.getActiveRecord(key);
    return record ? { ...record } : undefined;
  }

  private getActiveRecord(key: string): ClientVolumeRecord | undefined {
    const now = this.currentNow();
    const record = this.clientVolumes.get(key);
    if (!record) return undefined;
    if (now - record.lastUpdatedMs > this.epochTtlMs) {
      this.clientVolumes.delete(key);
      return undefined;
    }
    return record;
  }

  /**
   * Clears volume records. Set resetClock after a wall-clock correction to
   * start tracking new records from the corrected clock.
   */
  public clear(options: { resetClock?: boolean } = {}): void {
    this.clientVolumes.clear();
    if (options.resetClock) this.lastObservedNow = Number.NEGATIVE_INFINITY;
  }
}
