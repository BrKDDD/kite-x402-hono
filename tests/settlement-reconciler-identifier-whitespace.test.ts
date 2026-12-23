import { describe, expect, test } from "bun:test";
import {
  SettlementReconciler,
  type SettlementReceipt,
} from "../src/settlement-reconciler.js";

const receipt = (
  txHash: string,
  overrides: Partial<Record<keyof SettlementReceipt, unknown>> = {},
): SettlementReceipt =>
  ({
    txHash,
    payer: "0xAAAA",
    payTo: "0xBBBB",
    amount: "100",
    network: "eip155:2368",
    timestamp: 1,
    success: true,
    ...overrides,
  }) as SettlementReceipt;

// Deduplication and payer indexing only fold case, so surrounding whitespace
// used to turn one settlement into several retained receipts.
const paddedTxHashes = [
  ["leading space", " 0x1111"],
  ["trailing space", "0x1111 "],
  ["both sides", " 0x1111 "],
  ["leading tab", "\t0x1111"],
  ["trailing newline", "0x1111\n"],
  ["non-breaking space", "0x1111\u00a0"],
  ["whitespace only", "   "],
] as const;

const paddedAddresses = [
  ["leading space", " 0xAAAA"],
  ["trailing space", "0xAAAA "],
  ["trailing tab", "0xAAAA\t"],
  ["whitespace only", " "],
] as const;

describe("SettlementReconciler.record whitespace in identifiers", () => {
  for (const [label, value] of paddedTxHashes) {
    test("rejects a " + label + " txHash", () => {
      const store = new SettlementReconciler(10, "eip155:2368");
      expect(() => store.record(receipt(value))).toThrow(
        "Invalid transaction hash in settlement receipt",
      );
      expect(store.size()).toBe(0);
    });
  }

  test("a whitespace-only txHash is invalid rather than missing", () => {
    const store = new SettlementReconciler();
    expect(() => store.record(receipt(""))).toThrow(
      "Missing transaction hash in settlement receipt",
    );
    expect(() => store.record(receipt(" "))).toThrow(
      "Invalid transaction hash in settlement receipt",
    );
  });

  test("a padded replay of a recorded txHash no longer inflates the total", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    store.record(receipt("0x1111"));
    for (const [, value] of paddedTxHashes.slice(0, 6)) {
      expect(() => store.record(receipt(value))).toThrow(
        "Invalid transaction hash in settlement receipt",
      );
    }
    store.record(receipt("0X1111"));
    expect(store.size()).toBe(1);
    expect(store.getSummary()).toEqual({
      totalSettledAmount: 100n,
      successfulSettlements: 1,
      failedSettlements: 0,
      uniquePayersCount: 1,
    });
  });

  for (const [label, value] of paddedAddresses) {
    test("rejects a " + label + " payer", () => {
      const store = new SettlementReconciler(10, "eip155:2368");
      expect(() => store.record(receipt("0x1111", { payer: value }))).toThrow(
        "Invalid settlement payer",
      );
      expect(store.size()).toBe(0);
    });

    test("rejects a " + label + " payTo", () => {
      const store = new SettlementReconciler(10, "eip155:2368");
      expect(() => store.record(receipt("0x1111", { payTo: value }))).toThrow(
        "Invalid settlement recipient",
      );
      expect(store.size()).toBe(0);
    });
  }

  test("a padded payer no longer splits one payer into several", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    store.record(receipt("0x1111"));
    expect(() => store.record(receipt("0x2222", { payer: "0xaaaa " }))).toThrow(
      "Invalid settlement payer",
    );
    store.record(receipt("0x3333", { payer: "0xaaaa" }));
    expect(store.getSummary().uniquePayersCount).toBe(1);
    expect(store.getByPayer("0xAAAA").map((r) => r.txHash)).toEqual([
      "0x1111",
      "0x3333",
    ]);
  });

  test("keeps accepting empty payer and payTo strings", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    store.record(receipt("0x1111", { payer: "", payTo: "" }));
    expect(store.size()).toBe(1);
    expect(store.getByTxHash("0x1111")?.payer).toBe("");
  });

  test("keeps accepting identifiers with inner spaces", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    store.record(receipt("tx 1", { payer: "payer one", payTo: "pay to" }));
    expect(store.getByTxHash("TX 1")?.payer).toBe("payer one");
  });

  test("a rejected padded receipt does not bind the network", () => {
    const store = new SettlementReconciler();
    expect(() =>
      store.record(receipt("0x1111 ", { network: "eip155:2366" })),
    ).toThrow("Invalid transaction hash in settlement receipt");
    store.record(receipt("0x2222", { network: "eip155:2368" }));
    expect(store.size()).toBe(1);
    expect(() =>
      store.record(receipt("0x3333", { network: "eip155:2366" })),
    ).toThrow("Settlement network does not match this reconciler");
  });

  test("a rejected padded receipt does not evict at capacity", () => {
    const store = new SettlementReconciler(1, "eip155:2368");
    store.record(receipt("0x1111"));
    expect(() => store.record(receipt("0x2222", { payTo: " 0xBBBB" }))).toThrow(
      "Invalid settlement recipient",
    );
    expect(store.getByTxHash("0x1111")).toBeDefined();
    expect(store.size()).toBe(1);
  });

  test("a rejected padded duplicate does not disturb the stored receipt", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    store.record(receipt("0x1111", { amount: "7" }));
    expect(() => store.record(receipt("0x1111\n", { amount: "9" }))).toThrow(
      "Invalid transaction hash in settlement receipt",
    );
    expect(store.getByTxHash("0x1111")?.amountAtomic).toBe(7n);
  });

  test("validates the single observed value of a stateful txHash getter", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    let reads = 0;
    const input = receipt("0x1111", {
      get txHash(): string {
        reads++;
        return reads === 1 ? "0x1111 " : "0x1111";
      },
    });
    expect(() => store.record(input)).toThrow(
      "Invalid transaction hash in settlement receipt",
    );
    expect(reads).toBe(1);
    expect(store.size()).toBe(0);
  });

  test("lookups with padded identifiers still report no match", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    store.record(receipt("0x1111"));
    expect(store.getByTxHash(" 0x1111")).toBeUndefined();
    expect(store.getByPayer("0xAAAA ")).toEqual([]);
    expect(store.query({ payer: "0xAAAA " })).toEqual([]);
  });
});
