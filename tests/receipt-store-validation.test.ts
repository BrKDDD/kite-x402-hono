import { expect, test } from "bun:test";
import { ReceiptStore, type StoredReceipt } from "../src/receipt-store.js";

test("rejects invalid receipts without deleting an existing receipt or corrupting volume", () => {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  const now = Date.now();
  const valid: StoredReceipt = {
    txHash: "0xkeep",
    requestId: "req-keep",
    payerAddress: "0xPayer",
    recipientAddress: "0xRecipient",
    amountAtomic: 100n,
    network: "eip155:2368",
    timestampMs: now,
  };
  store.saveReceipt(valid);

  const invalidReceipts: StoredReceipt[] = [
    { ...valid, timestampMs: NaN },
    { ...valid, timestampMs: Infinity },
    { ...valid, timestampMs: -Infinity },
    { ...valid, amountAtomic: -1n },
    { ...valid, amountAtomic: 50 as unknown as bigint },
    { ...valid, txHash: "" },
    { ...valid, payerAddress: "" },
  ];

  for (const bad of invalidReceipts) {
    expect(() => store.saveReceipt(bad)).toThrow(/Invalid receipt/);
  }

  expect(store.size()).toBe(1);
  expect(store.getByTxHash("0xkeep")?.amountAtomic).toBe(100n);
  expect(store.getPayerVolume("0xpayer")).toBe(100n);
});

test("snapshots stateful getters once so later mutations cannot poison stored receipts", () => {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  const now = Date.now();
  let timeReads = 0;
  let amountReads = 0;
  const stateful: StoredReceipt = {
    txHash: "0xstateful",
    requestId: "req-stateful",
    payerAddress: "0xPayer",
    recipientAddress: "0xRecipient",
    get amountAtomic(): bigint {
      amountReads++;
      return amountReads === 1 ? 250n : -999n;
    },
    network: "eip155:2368",
    get timestampMs(): number {
      timeReads++;
      return timeReads === 1 ? now : NaN;
    },
  };

  store.saveReceipt(stateful);
  expect(store.size()).toBe(1);
  expect(store.getByTxHash("0xstateful")?.amountAtomic).toBe(250n);
  expect(store.getByTxHash("0xstateful")?.timestampMs).toBe(now);
  expect(store.getPayerVolume("0xpayer")).toBe(250n);
});
