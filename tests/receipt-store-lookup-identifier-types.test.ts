import { expect, test } from "bun:test";
import { ReceiptStore, type StoredReceipt } from "../src/receipt-store.js";

const NOW = Date.now();

function receipt(overrides: Partial<StoredReceipt> = {}): StoredReceipt {
  return {
    txHash: "0xabc",
    requestId: "req-1",
    payerAddress: "0xPayer",
    recipientAddress: "0xRecipient",
    amountAtomic: 100n,
    network: "eip155:2368",
    timestampMs: NOW,
    ...overrides,
  };
}

function seededStore(): ReceiptStore {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  store.saveReceipt(receipt());
  store.saveReceipt(
    receipt({ txHash: "0xdef", requestId: "req-2", amountAtomic: 25n }),
  );
  return store;
}

const stored = receipt({ payerAddress: "0xpayer" });

// Values that are not primitive strings. Boxed strings and objects that expose
// toLowerCase() previously resolved to a stored key, so a non-string lookup
// returned another caller's receipt or payer volume.
const nonStrings: [string, unknown][] = [
  ["undefined", undefined],
  ["null", null],
  ["number", 5],
  ["bigint", 1n],
  ["boolean", true],
  ["symbol", Symbol("0xabc")],
  ["plain object", {}],
  ["array", ["0xabc"]],
  ["boxed tx hash", new String("0xABC")],
  ["boxed payer", new String("0xPAYER")],
  [
    "object with toLowerCase",
    {
      toLowerCase: () => "0xabc",
    },
  ],
  [
    "object whose toLowerCase returns the payer",
    {
      toLowerCase: () => "0xpayer",
    },
  ],
];

test.each(nonStrings)(
  "getByTxHash returns no match for a %s lookup",
  (_label, value) => {
    const store = seededStore();
    expect(store.getByTxHash(value as string)).toBeUndefined();
    expect(store.getByTxHash("0xABC")).toEqual(stored);
    expect(store.size()).toBe(2);
  },
);

test.each(nonStrings)(
  "getByPayer returns no receipts for a %s lookup",
  (_label, value) => {
    const store = seededStore();
    expect(store.getByPayer(value as string)).toEqual([]);
    expect(store.getByPayer("0xPAYER").map((item) => item.txHash)).toEqual([
      "0xabc",
      "0xdef",
    ]);
  },
);

test.each(nonStrings)(
  "getPayerVolume reports zero for a %s lookup",
  (_label, value) => {
    const store = seededStore();
    expect(store.getPayerVolume(value as string)).toBe(0n);
    expect(store.getPayerVolume("0xpayer")).toBe(125n);
  },
);

test("a custom payer view is not asked to total a non-string payer", () => {
  class FilteredStore extends ReceiptStore {
    calls: unknown[] = [];
    override getByPayer(payerAddress: string): StoredReceipt[] {
      this.calls.push(payerAddress);
      return super.getByPayer(payerAddress);
    }
  }
  const store = new FilteredStore({ retentionMs: 60_000 });
  store.saveReceipt(receipt());
  expect(store.getPayerVolume(new String("0xpayer") as unknown as string)).toBe(
    0n,
  );
  expect(store.calls).toEqual([]);
  expect(store.getPayerVolume("0xpayer")).toBe(100n);
  expect(store.calls).toEqual(["0xpayer"]);
});

test("string lookups keep case folding, misses, and padded-query misses", () => {
  const store = seededStore();
  expect(store.getByTxHash("0xAbC")).toEqual(stored);
  expect(store.getByTxHash("0xmissing")).toBeUndefined();
  expect(store.getByTxHash(" 0xabc ")).toBeUndefined();
  expect(store.getByPayer("0xpayer").map((item) => item.txHash)).toEqual([
    "0xabc",
    "0xdef",
  ]);
  expect(store.getByPayer("0xother")).toEqual([]);
  expect(store.getPayerVolume("0xPAYER")).toBe(125n);
  expect(store.getPayerVolume("0xother")).toBe(0n);
});
