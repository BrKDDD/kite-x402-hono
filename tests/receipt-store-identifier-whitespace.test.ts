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

const identifierFields: (
  | "txHash"
  | "requestId"
  | "payerAddress"
  | "recipientAddress"
  | "network"
)[] = ["txHash", "requestId", "payerAddress", "recipientAddress", "network"];

const paddings: [string, (value: string) => string][] = [
  ["leading space", (value) => ` ${value}`],
  ["trailing space", (value) => `${value} `],
  ["surrounding spaces", (value) => `  ${value}  `],
  ["trailing tab", (value) => `${value}\t`],
  ["leading newline", (value) => `\n${value}`],
  ["leading no-break space", (value) => `\u00a0${value}`],
  ["trailing ideographic space", (value) => `${value}\u3000`],
];

test.each(
  identifierFields.flatMap((field) =>
    paddings.map(
      ([label, pad]) => [field, label, pad(receipt()[field])] as const,
    ),
  ),
)(
  "rejects %s with %s before changing archive state",
  (field, _label, value) => {
    const store = new ReceiptStore({ maxEntries: 1, retentionMs: 60_000 });
    store.saveReceipt(receipt({ txHash: "0xkeep" }));
    expect(() =>
      store.saveReceipt({ ...receipt({ txHash: "0xnew" }), [field]: value }),
    ).toThrow(/Invalid receipt/);
    // At capacity, an accepted padded receipt would evict the live one.
    expect(store.size()).toBe(1);
    expect(store.getByTxHash("0xkeep")).toEqual(
      receipt({ txHash: "0xkeep", payerAddress: "0xpayer" }),
    );
    expect(store.getByTxHash("0xnew")).toBeUndefined();
  },
);

test.each(identifierFields.map((field) => [field]))(
  "rejects a whitespace-only %s",
  (field) => {
    const store = new ReceiptStore({ retentionMs: 60_000 });
    for (const blank of [" ", "   ", "\t", "\n", "\u00a0"]) {
      expect(() => store.saveReceipt({ ...receipt(), [field]: blank })).toThrow(
        /Invalid receipt/,
      );
    }
    expect(store.size()).toBe(0);
  },
);

test("a padded replay of a stored txHash is not archived or counted twice", () => {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  store.saveReceipt(receipt());
  expect(() => store.saveReceipt(receipt({ txHash: " 0xabc " }))).toThrow(
    /Invalid receipt/,
  );
  expect(() => store.saveReceipt(receipt({ txHash: "0xABC\t" }))).toThrow(
    /Invalid receipt/,
  );
  expect(store.size()).toBe(1);
  expect(store.getByPayer("0xpayer").map((r) => r.txHash)).toEqual(["0xabc"]);
  expect(store.getPayerVolume("0xpayer")).toBe(100n);
});

test("a padded payer does not split one payer's receipts or volume", () => {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  store.saveReceipt(receipt({ txHash: "0x1" }));
  expect(() =>
    store.saveReceipt(receipt({ txHash: "0x2", payerAddress: " 0xpayer" })),
  ).toThrow(/Invalid receipt/);
  store.saveReceipt(receipt({ txHash: "0x2", payerAddress: "0xPAYER" }));
  expect(
    store
      .getByPayer("0xpayer")
      .map((r) => r.txHash)
      .sort(),
  ).toEqual(["0x1", "0x2"]);
  expect(store.getPayerVolume("0xpayer")).toBe(200n);
  expect(store.getByPayer(" 0xpayer")).toEqual([]);
});

test("a rejected padded overwrite keeps the stored receipt", () => {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  store.saveReceipt(receipt());
  expect(() =>
    store.saveReceipt(receipt({ txHash: "0xabc ", amountAtomic: 5n })),
  ).toThrow(/Invalid receipt/);
  expect(store.getByTxHash("0xabc")?.amountAtomic).toBe(100n);
  expect(store.size()).toBe(1);
});

test("identifiers with internal spaces and case variants stay accepted", () => {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  store.saveReceipt(
    receipt({
      txHash: "0xAB C",
      requestId: "req 1",
      payerAddress: "0xPa yer",
      recipientAddress: "0xRec ipient",
      network: "kite testnet",
    }),
  );
  expect(store.getByTxHash("0xab c")).toMatchObject({
    txHash: "0xab c",
    requestId: "req 1",
    payerAddress: "0xpa yer",
    recipientAddress: "0xRec ipient",
    network: "kite testnet",
  });
});

test("whitespace is checked on the snapshot read once from a getter", () => {
  const store = new ReceiptStore({ retentionMs: 60_000 });
  let reads = 0;
  const input = {
    ...receipt(),
    get txHash() {
      reads++;
      return reads === 1 ? "0xabc" : " 0xabc ";
    },
  };
  store.saveReceipt(input);
  expect(reads).toBe(1);
  expect(store.getByTxHash("0xabc")?.txHash).toBe("0xabc");

  let paddedReads = 0;
  expect(() =>
    store.saveReceipt({
      ...receipt({ txHash: "0xdef" }),
      get payerAddress() {
        paddedReads++;
        return paddedReads === 1 ? "0xPayer " : "0xPayer";
      },
    }),
  ).toThrow(/Invalid receipt/);
  expect(paddedReads).toBe(1);
  expect(store.size()).toBe(1);
});
