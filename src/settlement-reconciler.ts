/**
 * In-memory settlement reconciler and receipt store for x402 payment services.
 * Tracks confirmed facilitator settlement transaction hashes, amounts, and
 * payer addresses for post-payment audits, telemetry, and reconciliation.
 */

import { tryParseAtomicAmount } from "./amount.js";

export interface SettlementReceipt {
  txHash: string;
  payer: string;
  payTo: string;
  amount: bigint | number | string;
  network: string;
  timestamp: number;
  success: boolean;
  errorReason?: string;
}

/**
 * A receipt that has been accepted by the reconciler.
 *
 * `amountAtomic` is the parsed form of `amount` for successful receipts, computed
 * once on entry. It is always a non-negative integer below 2^256, which is what
 * makes aggregation total: no recorded settlement can be skipped during summation.
 * Failed receipts keep the previous permissive behaviour because their amount
 * never enters the total; an unrepresentable amount is stored as 0n here while
 * the original `amount` is retained verbatim.
 */
export interface StoredSettlementReceipt extends SettlementReceipt {
  readonly amountAtomic: bigint;
}

export interface ReconcilerSummary {
  totalSettledAmount: bigint;
  successfulSettlements: number;
  failedSettlements: number;
  uniquePayersCount: number;
}

export interface SettlementQuery {
  payer?: string;
  success?: boolean;
  limit?: number;
}

export class SettlementReconciler {
  private receiptsByTx: Map<string, StoredSettlementReceipt> = new Map();
  // 两个 Map 使用相同交易键；付款人索引保留插入顺序，淘汰不移动其他回执。
  private receiptsByPayer = new Map<
    string,
    Map<string, StoredSettlementReceipt>
  >();
  // 槽位按接受顺序循环使用，长度最多为容量；不移动已有交易哈希。
  private orderedTxHashes: string[] = [];
  private oldestTxIndex = 0;
  private readonly maxCapacity: number;
  private network: string | undefined;

  constructor(maxCapacity: number = 5_000, network?: string) {
    if (!Number.isSafeInteger(maxCapacity) || maxCapacity < 1)
      throw new Error("Invalid receipt capacity");
    if (network !== undefined && (!network || network.trim() !== network))
      throw new Error("Invalid settlement network");
    this.maxCapacity = maxCapacity;
    this.network = network;
  }

  record(receipt: SettlementReceipt): void {
    // Snapshot once so stateful getters cannot change network or amount after validation.
    const snapshot: SettlementReceipt = {
      txHash: receipt.txHash,
      payer: receipt.payer,
      payTo: receipt.payTo,
      amount: receipt.amount,
      network: receipt.network,
      timestamp: receipt.timestamp,
      success: receipt.success,
      ...(receipt.errorReason === undefined
        ? {}
        : { errorReason: receipt.errorReason }),
    };

    // 成功标志必须明确为布尔值，避免真假值统计与严格布尔查询产生不同分类。
    if (typeof snapshot.success !== "boolean")
      throw new Error("Invalid settlement success flag");

    if (!snapshot.txHash) {
      throw new Error("Missing transaction hash in settlement receipt");
    }

    if (!snapshot.network || snapshot.network.trim() !== snapshot.network)
      throw new Error("Invalid settlement network");
    if (this.network !== undefined && snapshot.network !== this.network)
      throw new Error("Settlement network does not match this reconciler");

    // Reject an unrepresentable amount on a successful settlement before the
    // duplicate check, and parse once here so aggregation never interprets it
    // again. Failed settlements keep their previous permissive behaviour: their
    // amount is telemetry only and never reaches the total.
    const parsedAmount = tryParseAtomicAmount(snapshot.amount);
    if (snapshot.success && parsedAmount === null)
      throw new Error("Invalid settlement amount");
    const amountAtomic = parsedAmount ?? 0n;

    const txKey = snapshot.txHash.toLowerCase();
    const payerKey = snapshot.payer.toLowerCase();
    if (this.receiptsByTx.has(txKey)) return;
    const stored: StoredSettlementReceipt = { ...snapshot, amountAtomic };

    // 重复交易在此前返回，不会续期或移动环形队列的写入位置。
    if (this.receiptsByTx.size >= this.maxCapacity) {
      const oldestTx = this.orderedTxHashes[this.oldestTxIndex]!;
      const evicted = this.receiptsByTx.get(oldestTx)!;
      this.receiptsByTx.delete(oldestTx);
      const evictedPayer = evicted.payer.toLowerCase();
      const payerReceipts = this.receiptsByPayer.get(evictedPayer)!;
      payerReceipts.delete(oldestTx);
      if (payerReceipts.size === 0) this.receiptsByPayer.delete(evictedPayer);
      this.orderedTxHashes[this.oldestTxIndex] = txKey;
      this.oldestTxIndex = (this.oldestTxIndex + 1) % this.maxCapacity;
    } else {
      this.orderedTxHashes.push(txKey);
    }

    this.network ??= stored.network;
    this.receiptsByTx.set(txKey, stored);
    const payerReceipts = this.receiptsByPayer.get(payerKey) ?? new Map();
    payerReceipts.set(txKey, stored);
    this.receiptsByPayer.set(payerKey, payerReceipts);
  }

  getByTxHash(txHash: string): StoredSettlementReceipt | undefined {
    const found = this.receiptsByTx.get(txHash.toLowerCase());
    return found ? { ...found } : undefined;
  }

  getByPayer(payer: string): StoredSettlementReceipt[] {
    return Array.from(
      this.receiptsByPayer.get(payer.toLowerCase())?.values() ?? [],
      (r) => ({ ...r }),
    );
  }

  query(filter: SettlementQuery = {}): StoredSettlementReceipt[] {
    // Snapshot each filter field once so validation and execution observe the
    // same caller-supplied value even when it is backed by a stateful getter.
    let matches: StoredSettlementReceipt[];

    const payer = filter.payer;
    if (payer) {
      matches = this.getByPayer(payer);
    } else {
      matches = Array.from(this.receiptsByTx.values());
    }

    const success = filter.success;
    if (success !== undefined) {
      matches = matches.filter((r) => r.success === success);
    }

    const limit = filter.limit;
    if (limit !== undefined) {
      if (!Number.isSafeInteger(limit) || limit < 0)
        throw new Error("Invalid query limit");
      matches = matches.slice(0, limit);
    }

    return matches.map((r) => ({ ...r }));
  }

  getSummary(): ReconcilerSummary {
    let total = 0n;
    let successful = 0;
    let failed = 0;

    for (const receipt of this.receiptsByTx.values()) {
      if (receipt.success) {
        successful++;
        // Already parsed and range-checked on entry, so every successful
        // settlement contributes: the total cannot be silently under-reported.
        total += receipt.amountAtomic;
      } else {
        failed++;
      }
    }

    return {
      totalSettledAmount: total,
      successfulSettlements: successful,
      failedSettlements: failed,
      uniquePayersCount: this.receiptsByPayer.size,
    };
  }

  size(): number {
    return this.receiptsByTx.size;
  }

  /** The network binding survives clear; use a new instance for another network. */
  clear(): void {
    this.receiptsByTx.clear();
    this.receiptsByPayer.clear();
    this.orderedTxHashes = [];
    this.oldestTxIndex = 0;
  }
}
