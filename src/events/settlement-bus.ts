import { EventEmitter } from "node:events";

import { tryParseAtomicAmount } from "../amount.js";

export interface SettlementEvent {
  payer: string;
  /** Atomic units; use bigint/string for values above Number.MAX_SAFE_INTEGER. */
  amount: bigint | string | number;
  txHash: string;
}

function isBareNonEmptyString(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value
  );
}

/** Synchronous in-process notifications; listener exceptions propagate to caller. */
export class SettlementBus extends EventEmitter {
  public emitSettlement(event: SettlementEvent): boolean {
    if (event === null || typeof event !== "object" || Array.isArray(event))
      throw new Error("Invalid settlement event");
    // 使用同一份快照校验和通知，避免 getter 重读或隐式数值转换改变事件含义。
    const snapshot = { ...event };
    // 展开仅复制自有可枚举字段；补齐接口字段，且不重读已捕获的 getter 或丢掉额外字段。
    if (!Object.hasOwn(snapshot, "payer")) snapshot.payer = event.payer;
    if (!Object.hasOwn(snapshot, "amount")) snapshot.amount = event.amount;
    if (!Object.hasOwn(snapshot, "txHash")) snapshot.txHash = event.txHash;
    if (
      !isBareNonEmptyString(snapshot.payer) ||
      !isBareNonEmptyString(snapshot.txHash) ||
      // Use the package-wide atomic amount definition. A local rule drifting
      // from tryParseAtomicAmount lets an amount through the bus that the
      // reconciler or receipt cache then rejects downstream.
      tryParseAtomicAmount(snapshot.amount) === null
    )
      throw new Error("Invalid settlement event");
    return this.emit("settlement", Object.freeze(snapshot));
  }
}
