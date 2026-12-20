import { expect, test } from "bun:test";
import { ReceiptStore, type StoredReceipt } from "../src/receipt-store.js";

const NOW = Date.now();

function receipt(overrides: Partial<StoredReceipt> = {}): StoredReceipt {
  return {
    txHash: "0xkeep",
    requestId: "req-keep",
    payerAddress: "0xPayer",
    recipientAddress: "0xRecipient",
    amountAtomic: 100n,
    network: "eip155:2368",
    timestampMs: NOW,
    ...overrides,
  };
}

test.each([
  ["requestId", ""],
  ["recipientAddress", ""],
  ["network", ""],
])("rejects empty %s without evicting a live receipt", (field, value) => {
  const store = new ReceiptStore({ maxEntries: 1, retentionMs: 60_000 });
  store.saveReceipt(receipt());
  expect(() =>
    store.saveReceipt({ ...receipt({ txHash: "0xnew" }), [field]: value }),
  ).toThrow(/Invalid receipt/);
  expect(store.size()).toBe(1);
  expect(store.getByTxHash("0xkeep")).toEqual(
    receipt({ payerAddress: "0xpayer" }),
  );
  expect(store.getByTxHash("0xnew")).toBeUndefined();
});

test.each([
  ["requestId", null],
  ["requestId", 123],
  ["requestId", { label: "mutable" }],
  ["requestId", ["req"]],
  ["requestId", new String("boxed")],
  ["recipientAddress", true],
  ["recipientAddress", { label: "mutable" }],
  ["network", 42],
  ["network", { label: "mutable" }],
])(
  "rejects non-string %s metadata before changing archive state",
  (field, value) => {
    const store = new ReceiptStore({ maxEntries: 1, retentionMs: 60_000 });
    store.saveReceipt(receipt());
    expect(() =>
      store.saveReceipt({
        ...receipt({ txHash: "0xnew", payerAddress: "0xOther" }),
        [field]: value,
      }),
    ).toThrow(/Invalid receipt/);
    expect(store.size()).toBe(1);
    expect(store.getByTxHash("0xkeep")).toEqual(
      receipt({ payerAddress: "0xpayer" }),
    );
    expect(store.getPayerVolume("0xother")).toBe(0n);
  },
);

test("valid string metadata remains stored and returned as isolated values", () => {
  const store = new ReceiptStore({ maxEntries: 1, retentionMs: 60_000 });
  const input = receipt({
    txHash: "0xvalid",
    requestId: "req-valid",
    recipientAddress: "0xMerchant",
    network: "kite-testnet",
  });
  store.saveReceipt(input);
  input.requestId = "changed-input";
  input.recipientAddress = "changed-recipient";
  input.network = "changed-network";
  const expected = receipt({
    txHash: "0xvalid",
    payerAddress: "0xpayer",
    requestId: "req-valid",
    recipientAddress: "0xMerchant",
    network: "kite-testnet",
  });
  expect(store.getByTxHash("0xvalid")).toEqual(expected);
  const found = store.getByTxHash("0xvalid")!;
  found.requestId = "changed-output";
  found.recipientAddress = "changed-output";
  found.network = "changed-output";
  expect(store.getByTxHash("0xvalid")).toEqual(expected);
});

test("getter-backed valid metadata is read once and retained", () => {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  const reads = { requestId: 0, recipientAddress: 0, network: 0 };
  store.saveReceipt({
    ...receipt({ txHash: "0xgetter" }),
    get requestId() {
      reads.requestId++;
      return reads.requestId === 1 ? "req-getter" : "";
    },
    get recipientAddress() {
      reads.recipientAddress++;
      return reads.recipientAddress === 1 ? "0xMerchant" : "";
    },
    get network() {
      reads.network++;
      return reads.network === 1 ? "eip155:2368" : "";
    },
  });
  expect(reads).toEqual({ requestId: 1, recipientAddress: 1, network: 1 });
  expect(store.getByTxHash("0xgetter")).toMatchObject({
    requestId: "req-getter",
    recipientAddress: "0xMerchant",
    network: "eip155:2368",
  });
});
