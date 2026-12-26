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
  /** Apply an explicitly empty payer filter to unattributed receipts. */
  matchEmptyPayer?: boolean;
  success?: boolean;
  limit?: number;
}

export class SettlementReconciler {
  private receiptsByTx: Map<string, StoredSettlementReceipt> = new Map();
  private receiptsByPayer: Map<string, StoredSettlementReceipt[]> = new Map();
  private orderedTxHashes: string[] = [];
  private readonly maxCapacity: number;
  private network: string | undefined;

  constructor(maxCapacity: number = 5_000, network?: string) {
    if (!Number.isSafeInteger(maxCapacity) || maxCapacity < 1)
      throw new Error("Invalid receipt capacity");
    // 与 record() 一致：显式 network 必须是非空、无首尾空白的原始字符串。
    // 非字符串会在 trim() 抛 TypeError；可调用 trim 的对象则可能被存成绑定。
    if (
      network !== undefined &&
      (typeof network !== "string" || !network || network.trim() !== network)
    )
      throw new Error("Invalid settlement network");
    this.maxCapacity = maxCapacity;
    this.network = network;
  }

  record(receipt: SettlementReceipt): void {
    // null 或原始值会在读取 receipt.txHash 时抛出 TypeError（或得到 undefined），
    // 先以校验错误拒绝。函数没有回执字段，同样视为非法回执。
    if (receipt === null || typeof receipt !== "object")
      throw new Error("Invalid settlement receipt");
    // Snapshot once so stateful getters cannot change network or amount after validation.
    const errorReason: unknown = receipt.errorReason;
    const snapshot: SettlementReceipt = {
      txHash: receipt.txHash,
      payer: receipt.payer,
      payTo: receipt.payTo,
      amount: receipt.amount,
      network: receipt.network,
      timestamp: receipt.timestamp,
      success: receipt.success,
      ...(errorReason === undefined
        ? {}
        : { errorReason: errorReason as string }),
    };

    // errorReason 可选，但一旦提供就必须是原始字符串，避免包装 String 或对象被存入回执。
    if (errorReason !== undefined && typeof errorReason !== "string")
      throw new Error("Invalid settlement error reason");

    // 成功标志必须明确为布尔值，避免真假值统计与严格布尔查询产生不同分类。
    if (typeof snapshot.success !== "boolean")
      throw new Error("Invalid settlement success flag");

    // 标识字段必须是原始字符串；非字符串会在 toLowerCase()/trim() 处抛出 TypeError，
    // 而 String 包装对象虽有这些方法，却会把非原始值写入索引。
    if (snapshot.txHash != null && typeof snapshot.txHash !== "string")
      throw new Error("Invalid transaction hash in settlement receipt");
    if (!snapshot.txHash) {
      throw new Error("Missing transaction hash in settlement receipt");
    }

    // 去重键是 txHash.toLowerCase()，首尾空白不会被忽略：同一笔结算带上空格
    // 会被当作另一笔交易再次计入总额。与 network 一致，拒绝空白或未修剪的值。
    if (!snapshot.txHash.trim() || snapshot.txHash.trim() !== snapshot.txHash)
      throw new Error("Invalid transaction hash in settlement receipt");

    if (typeof snapshot.payer !== "string")
      throw new Error("Invalid settlement payer");
    // 付款人按 toLowerCase() 建索引；未修剪的付款人会拆分同一付款人的记录，
    // 并虚增 uniquePayersCount。空字符串付款人沿用既有行为继续接受。
    if (snapshot.payer.trim() !== snapshot.payer)
      throw new Error("Invalid settlement payer");
    if (typeof snapshot.payTo !== "string")
      throw new Error("Invalid settlement recipient");
    // 与付款人一致，空字符串收款人仍被接受，只拒绝首尾空白。
    if (snapshot.payTo.trim() !== snapshot.payTo)
      throw new Error("Invalid settlement recipient");

    if (
      typeof snapshot.network !== "string" ||
      !snapshot.network ||
      snapshot.network.trim() !== snapshot.network
    )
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

    if (!Number.isFinite(snapshot.timestamp))
      throw new Error("Invalid settlement timestamp");

    const txKey = snapshot.txHash.toLowerCase();
    const payerKey = snapshot.payer.toLowerCase();
    if (this.receiptsByTx.has(txKey)) return;
    const stored: StoredSettlementReceipt = { ...snapshot, amountAtomic };

    // Capacity eviction (FIFO)
    if (this.orderedTxHashes.length >= this.maxCapacity) {
      const oldestTx = this.orderedTxHashes.shift();
      if (oldestTx) {
        const evicted = this.receiptsByTx.get(oldestTx);
        this.receiptsByTx.delete(oldestTx);
        if (evicted) {
          const payerList = this.receiptsByPayer.get(
            evicted.payer.toLowerCase(),
          );
          if (payerList) {
            const idx = payerList.findIndex(
              (r) => r.txHash.toLowerCase() === oldestTx,
            );
            if (idx !== -1) payerList.splice(idx, 1);
            if (!payerList.length)
              this.receiptsByPayer.delete(evicted.payer.toLowerCase());
          }
        }
      }
    }

    this.network ??= stored.network;
    this.receiptsByTx.set(txKey, stored);
    this.orderedTxHashes.push(txKey);

    const payerList = this.receiptsByPayer.get(payerKey) ?? [];
    payerList.push(stored);
    this.receiptsByPayer.set(payerKey, payerList);
  }

  getByTxHash(txHash: string): StoredSettlementReceipt | undefined {
    // 非字符串查询不可能命中任何已存交易，按未找到处理而不是抛 TypeError。
    if (typeof txHash !== "string") return undefined;
    const found = this.receiptsByTx.get(txHash.toLowerCase());
    return found ? { ...found } : undefined;
  }

  getByPayer(payer: string): StoredSettlementReceipt[] {
    if (typeof payer !== "string") return [];
    return (this.receiptsByPayer.get(payer.toLowerCase()) ?? []).map((r) => ({
      ...r,
    }));
  }

  query(filter: SettlementQuery = {}): StoredSettlementReceipt[] {
    // 显式 undefined 会落到默认参数 {}；null 读取字段时抛 TypeError，
    // 原始值则读不到过滤字段而静默返回全部回执，因此一律拒绝非对象过滤条件。
    if (filter === null || typeof filter !== "object")
      throw new Error("Invalid settlement query");
    // Snapshot each filter field once so validation and execution observe the
    // same caller-supplied value even when it is backed by a stateful getter.
    let matches: StoredSettlementReceipt[];

    const payer = filter.payer;
    // 与 limit 一样拒绝非法过滤值：静默忽略会把“某付款人”的查询变成返回全部回执。
    if (payer != null && typeof payer !== "string")
      throw new Error("Invalid query payer");
    if (payer || (payer === "" && filter.matchEmptyPayer === true)) {
      matches = this.getByPayer(payer);
    } else {
      matches = Array.from(this.receiptsByTx.values());
    }

    const success: unknown = filter.success;
    // 非布尔值（如 "true"、1、null、包装 Boolean）永远不会与 r.success 严格相等，
    // 静默返回 [] 会掩盖调用方错误。
    if (success !== undefined && typeof success !== "boolean")
      throw new Error("Invalid query success filter");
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
  }
}
