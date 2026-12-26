import { expect, test } from "bun:test";
import {
  SettlementReconciler,
  type SettlementReceipt,
} from "../src/settlement-reconciler.js";

test("query handles limit 0 cleanly and rejects invalid negative or non-integer limits", () => {
  const reconciler = new SettlementReconciler(100, "eip155:2368");
  reconciler.record({
    txHash: "0x1111",
    payer: "0xaaaa",
    payTo: "0xbbbb",
    amount: "100",
    network: "eip155:2368",
    timestamp: 1,
    success: true,
  });
  reconciler.record({
    txHash: "0x2222",
    payer: "0xaaaa",
    payTo: "0xbbbb",
    amount: "200",
    network: "eip155:2368",
    timestamp: 2,
    success: true,
  });

  expect(reconciler.query({ limit: 0 })).toEqual([]);
  expect(reconciler.query({ limit: 1 })).toHaveLength(1);
  for (const invalid of [-1, 1.5, NaN, Infinity, -Infinity]) {
    expect(() => reconciler.query({ limit: invalid })).toThrow(/limit/i);
  }
});

test("record snapshots stateful getters so later mutations cannot store mismatched network or amount", () => {
  const reconciler = new SettlementReconciler(100, "eip155:2368");
  let netReads = 0;
  let amountReads = 0;
  const stateful: SettlementReceipt = {
    txHash: "0xstateful",
    payer: "0xaaaa",
    payTo: "0xbbbb",
    get amount() {
      amountReads++;
      return amountReads === 1 ? "500" : "-1";
    },
    get network() {
      netReads++;
      return netReads === 1 ? "eip155:2368" : "eip155:2366";
    },
    timestamp: 3,
    success: true,
  };

  reconciler.record(stateful);
  const stored = reconciler.getByTxHash("0xstateful");
  expect(stored?.network).toBe("eip155:2368");
  expect(stored?.amount).toBe("500");
  expect(stored?.amountAtomic).toBe(500n);
  expect(reconciler.getSummary().totalSettledAmount).toBe(500n);
});

const receipt: SettlementReceipt = {
  txHash: "0x1111",
  payer: "0xaaaa",
  payTo: "0xbbbb",
  amount: "100",
  network: "eip155:2368",
  timestamp: 0,
  success: true,
};

test("an invalid timestamp cannot bind the network or reserve a transaction hash", () => {
  const store = new SettlementReconciler();
  expect(() =>
    store.record({ ...receipt, network: "eip155:2366", timestamp: NaN }),
  ).toThrow("Invalid settlement timestamp");
  store.record(receipt);
  expect(store.getByTxHash(receipt.txHash)?.timestamp).toBe(0);
});

test("invalid timestamps cannot evict a retained settlement or change totals", () => {
  const store = new SettlementReconciler(1);
  store.record(receipt);
  const before = store.getSummary();
  for (const timestamp of [
    Infinity,
    -Infinity,
    null,
    undefined,
    "123",
    new Date(0),
  ]) {
    expect(() =>
      store.record({
        ...receipt,
        txHash: "0x2222",
        success: false,
        timestamp: timestamp as number,
      }),
    ).toThrow("Invalid settlement timestamp");
    expect(store.getSummary()).toEqual(before);
    expect(store.getByPayer(receipt.payer).map((r) => r.txHash)).toEqual([
      receipt.txHash,
    ]);
  }
});

test("record validates and stores the same finite timestamp snapshot", () => {
  const store = new SettlementReconciler();
  let reads = 0;
  store.record({
    ...receipt,
    get timestamp() {
      return ++reads === 1 ? 1.5 : NaN;
    },
  });
  expect(reads).toBe(1);
  expect(store.query()[0]?.timestamp).toBe(1.5);
});
