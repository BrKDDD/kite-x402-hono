import { expect, test } from "bun:test";
import {
  SettlementReconciler,
  type SettlementReceipt,
} from "../src/settlement-reconciler.js";

function receipt(
  overrides: Partial<SettlementReceipt> = {},
): SettlementReceipt {
  return {
    txHash: "0x1111",
    payer: "0xPayerA",
    payTo: "0xPayTo",
    amount: "100",
    network: "eip155:2368",
    timestamp: 1,
    success: true,
    ...overrides,
  };
}

test("query snapshots a stateful limit once before validating and slicing", () => {
  const reconciler = new SettlementReconciler();
  reconciler.record(receipt({ txHash: "0x1" }));
  reconciler.record(receipt({ txHash: "0x2" }));
  reconciler.record(receipt({ txHash: "0x3" }));

  let reads = 0;
  const result = reconciler.query({
    get limit() {
      reads++;
      // The repeated-access bug observes 1 for the first three reads and -1
      // when slicing, bypassing the invalid-limit rejection.
      return reads <= 3 ? 1 : -1;
    },
  });

  expect(reads).toBe(1);
  expect(result.map((item) => item.txHash)).toEqual(["0x1"]);
});

test("query snapshots a stateful success filter once for every receipt", () => {
  const reconciler = new SettlementReconciler();
  reconciler.record(receipt({ txHash: "0xok", success: true }));
  reconciler.record(receipt({ txHash: "0xfail", success: false }));

  let reads = 0;
  const result = reconciler.query({
    get success() {
      reads++;
      return reads === 1 ? true : false;
    },
  });

  expect(reads).toBe(1);
  expect(result.map((item) => item.txHash)).toEqual(["0xok"]);
});

test("query snapshots a stateful payer filter once before lookup", () => {
  const reconciler = new SettlementReconciler();
  reconciler.record(receipt({ txHash: "0xpayer", payer: "0xaaaa" }));

  let reads = 0;
  const result = reconciler.query({
    get payer(): string {
      reads++;
      // A second read returns undefined, which previously reached
      // getByPayer(undefined) and threw a TypeError.
      return reads === 1 ? "0xAAAA" : (undefined as unknown as string);
    },
  });

  expect(reads).toBe(1);
  expect(result.map((item) => item.txHash)).toEqual(["0xpayer"]);
});

test("invalid snapshotted limits are still rejected", () => {
  const reconciler = new SettlementReconciler();
  reconciler.record(receipt());
  expect(() => reconciler.query({ limit: -1 })).toThrow(/limit/i);
  expect(() => reconciler.query({ limit: 1.5 })).toThrow(/limit/i);
});
