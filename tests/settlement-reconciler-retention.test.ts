import { describe, expect, test } from "bun:test";
import {
  SettlementReconciler,
  type SettlementReceipt,
  type StoredSettlementReceipt,
} from "../src/settlement-reconciler.js";

// 合成回执只检验本地索引，不代表链上交易或已验证的付款凭证。
const receipt = (
  txHash: string,
  payer: string,
  amount: bigint = 7n,
  success = true,
): SettlementReceipt => ({
  txHash,
  payer,
  payTo: "recipient",
  amount,
  success,
  network: "kite-testnet",
  timestamp: 1000,
});

describe("settlement reconciler indexed retention compatibility", () => {
  test("duplicates and reads do not renew FIFO order or replace a receipt", () => {
    const store = new SettlementReconciler(2);
    const first = receipt("Tx-A", "Payer-A");
    store.record(first);
    store.record(receipt("tx-b", "payer-b"));
    store.record(receipt("TX-A", "different-payer", 999n, false));
    expect(store.getByTxHash("TX-A")?.payer).toBe("Payer-A");
    expect(store.getByPayer("PAYER-A")).toHaveLength(1);
    store.record(receipt("tx-c", "payer-c"));
    expect(store.getByTxHash("tx-a")).toBeUndefined();
    expect(store.getByPayer("payer-a")).toEqual([]);
    expect(store.query().map((r) => r.txHash)).toEqual(["tx-b", "tx-c"]);
    expect(store.getSummary().uniquePayersCount).toBe(2);
  });

  test("evicts one payer receipt at a time and drops its last index entry", () => {
    const store = new SettlementReconciler(3);
    store.record(receipt("a", "Same", 11n));
    store.record(receipt("b", "same", 23n, false));
    store.record(receipt("c", "other", 31n));
    store.record(receipt("d", "third", 41n));
    expect(store.getByPayer("SAME").map((r) => r.txHash)).toEqual(["b"]);
    expect(store.getSummary()).toEqual({
      totalSettledAmount: 72n,
      successfulSettlements: 2,
      failedSettlements: 1,
      uniquePayersCount: 3,
    });
    store.record(receipt("e", "OTHER", 43n));
    expect(store.getByPayer("same")).toEqual([]);
    expect(store.getByPayer("other").map((r) => r.txHash)).toEqual(["c", "e"]);
    expect(
      store.query({ success: true, limit: 2 }).map((r) => r.txHash),
    ).toEqual(["c", "d"]);
    expect(store.getSummary().uniquePayersCount).toBe(2);
  });

  test("rejected writes leave a full index intact and clear retains network binding", () => {
    const store = new SettlementReconciler(1);
    store.record(receipt("kept", "payer"));
    expect(() => store.record(receipt("invalid", "other", -1n))).toThrow(
      "Invalid settlement amount",
    );
    expect(() =>
      store.record({ ...receipt("wrong-network", "other"), network: "other" }),
    ).toThrow("Settlement network does not match this reconciler");
    expect(store.query().map((r) => r.txHash)).toEqual(["kept"]);
    store.clear();
    expect(store.size()).toBe(0);
    expect(store.getByPayer("payer")).toEqual([]);
    expect(() =>
      store.record({ ...receipt("wrong-network", "other"), network: "other" }),
    ).toThrow("Settlement network does not match this reconciler");
    store.record(receipt("reused", "new-payer"));
    expect(store.query().map((r) => r.txHash)).toEqual(["reused"]);
  });

  test("all public receipt collections remain owned snapshots", () => {
    const store = new SettlementReconciler(2);
    const original = receipt("Original-Case", "Payer-Case");
    store.record(original);
    original.payer = "changed-input";
    const byHash = store.getByTxHash("original-case")!;
    const byPayer = store.getByPayer("payer-case");
    const queried = store.query();
    for (const value of [byHash, ...byPayer, ...queried]) {
      value.txHash = "changed-hash";
      value.payer = "changed-payer";
      Object.assign(value, { amountAtomic: 999n });
    }
    byPayer.length = 0;
    queried.push({ ...byHash });
    expect(store.getByTxHash("ORIGINAL-CASE")).toEqual({
      ...receipt("Original-Case", "Payer-Case"),
      amountAtomic: 7n,
    });
    expect(store.getByPayer("payer-case")).toHaveLength(1);
    expect(store.getSummary().totalSettledAmount).toBe(7n);
  });

  for (const capacity of [1, 5, 17]) {
    for (const initialSeed of [0x13579bdf, 0x2468ace0]) {
      test(`matches an array history at capacity ${capacity}, seed ${initialSeed}`, () => {
        const store = new SettlementReconciler(capacity, "kite-testnet");
        let history: StoredSettlementReceipt[] = [];
        let random = initialSeed;
        const next = () => {
          random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
          return random;
        };
        // 参考模型只保存数组历史，线性查重/截断/筛选，不复制生产 Map 索引。
        const compare = () => {
          expect(store.size()).toBe(history.length);
          expect(store.query()).toEqual(history);
          for (let payer = 0; payer < 7; payer++) {
            const key = `payer-${payer}`;
            expect(store.getByPayer(key.toUpperCase())).toEqual(
              history.filter((r) => r.payer.toLowerCase() === key),
            );
          }
          expect(store.getSummary()).toEqual({
            totalSettledAmount: history.reduce(
              (sum, r) => sum + (r.success ? r.amountAtomic : 0n),
              0n,
            ),
            successfulSettlements: history.filter((r) => r.success).length,
            failedSettlements: history.filter((r) => !r.success).length,
            uniquePayersCount: new Set(
              history.map((r) => r.payer.toLowerCase()),
            ).size,
          });
        };
        for (let step = 0; step < 640; step++) {
          // 使用高位选择操作，避免线性同余发生器低位周期造成固定操作模式。
          const action = next() >>> 28;
          const hash = `tx-${(next() >>> 16) % 29}`;
          const payer = `payer-${(next() >>> 16) % 7}`;
          if (action < 10) {
            const amount = [0n, 17n, 9007199254740993n][next() % 3]!;
            const entry = receipt(
              step % 2 ? hash.toUpperCase() : hash,
              step % 3 ? payer : payer.toUpperCase(),
              amount,
              next() >>> 30 !== 0,
            );
            store.record(entry);
            if (!history.some((r) => r.txHash.toLowerCase() === hash)) {
              history = [...history, { ...entry, amountAtomic: amount }].slice(
                -capacity,
              );
            }
          } else if (action === 10) {
            expect(store.getByTxHash(hash.toUpperCase())).toEqual(
              history.find((r) => r.txHash.toLowerCase() === hash),
            );
          } else if (action === 11) {
            const success = next() >>> 31 === 0;
            const limit = next() % (capacity + 1);
            expect(
              store.query({ payer: payer.toUpperCase(), success, limit }),
            ).toEqual(
              history
                .filter(
                  (r) =>
                    r.payer.toLowerCase() === payer && r.success === success,
                )
                .slice(0, limit),
            );
          } else if (action === 12) {
            const copies = store.query();
            for (const copy of copies) copy.payer = "changed-snapshot";
          } else if (action === 13 && history.length > 0) {
            const old = history[next() % history.length]!;
            store.record({
              ...old,
              txHash: old.txHash.toUpperCase(),
              payer: "replacement",
            });
          } else if (action === 14) {
            expect(() => store.record(receipt(hash, payer, -1n))).toThrow(
              "Invalid settlement amount",
            );
          } else if (action === 15) {
            store.clear();
            history = [];
          }
          compare();
        }
      });
    }
  }
});
