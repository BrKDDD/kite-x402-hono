import { expect, spyOn, test } from "bun:test";
import { ReceiptStore, type StoredReceipt } from "../src/index.js";

const LIMIT = 1n << 256n;
const MAX = LIMIT - 1n;

function writeResult(store: ReceiptStore, input: StoredReceipt): string {
  try {
    store.saveReceipt(input);
    return "accepted";
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error.message;
  }
}

// 本地调用方提供的合成元数据；测试不生成链上回执，也不接触签名器、钱包或RPC。
function receipt(
  txHash: string,
  amountAtomic: bigint,
  payerAddress = "0xAlice",
  timestampMs = Date.now(),
): StoredReceipt {
  return {
    txHash,
    amountAtomic,
    payerAddress,
    timestampMs,
    requestId: "fixture-call",
    recipientAddress: "0xMerchant",
    network: "eip155:2368",
  };
}

test("receipt archive rejects oversized transfers before FIFO eviction", () => {
  for (const amount of [LIMIT, LIMIT + 1n, 1n << 4096n]) {
    const store = new ReceiptStore({ maxEntries: 1 });
    const valid = receipt("0xKept", 7n);
    store.saveReceipt(valid);
    const outcome = writeResult(store, receipt("0xOversized", amount));
    // 先取得全部公开观察，再断言拒绝；原版失败也须显示真实淘汰/金额污染。
    expect({
      outcome,
      kept: store.getByTxHash("0xkept")?.amountAtomic,
      volume: store.getPayerVolume("0xalice"),
    }).toEqual({ outcome: "Invalid receipt", kept: 7n, volume: 7n });
    expect(store.getByTxHash("0xkept")?.requestId).toBe(valid.requestId);
    expect(store.getByTxHash("0xoversized")).toBeUndefined();
    expect(store.getPayerVolume("0xalice")).toBe(7n);
    expect(store.size()).toBe(1);
  }
});

test("receipt archive rejects oversized replacement without moving payer ownership", () => {
  const store = new ReceiptStore({ maxEntries: 1 });
  store.saveReceipt(receipt("0xSame", 9n));
  const outcome = writeResult(store, receipt("0xSAME", LIMIT, "0xBob"));
  expect({
    outcome,
    amount: store.getByTxHash("0xsame")?.amountAtomic,
    alice: store.getPayerVolume("0xalice"),
    bob: store.getPayerVolume("0xbob"),
  }).toEqual({ outcome: "Invalid receipt", amount: 9n, alice: 9n, bob: 0n });
  expect(store.getByTxHash("0xsame")?.amountAtomic).toBe(9n);
  expect(store.getByPayer("0xalice").map((entry) => entry.txHash)).toEqual([
    "0xsame",
  ]);
  expect(store.getByPayer("0xbob")).toEqual([]);
  expect(store.getPayerVolume("0xalice")).toBe(9n);
  expect(store.getPayerVolume("0xbob")).toBe(0n);
});

test("receipt archive validates stale oversized input before deleting a live receipt", () => {
  let now = 10000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const store = new ReceiptStore({ maxEntries: 1, retentionMs: 1000 });
    store.saveReceipt(receipt("0xSame", 9n));
    const outcome = writeResult(store, receipt("0xSAME", LIMIT, "0xBob", 8000));
    expect({
      outcome,
      amount: store.getByTxHash("0xsame")?.amountAtomic,
      volume: store.getPayerVolume("0xalice"),
    }).toEqual({ outcome: "Invalid receipt", amount: 9n, volume: 9n });
    expect(store.getByTxHash("0xsame")?.amountAtomic).toBe(9n);
    expect(store.getPayerVolume("0xalice")).toBe(9n);
    now = 11000;
    store.saveReceipt(receipt("0xNext", 5n));
    expect(store.getByTxHash("0xsame")).toBeUndefined();
    expect(store.getByTxHash("0xnext")?.amountAtomic).toBe(5n);
    expect(store.getPayerVolume("0xalice")).toBe(5n);
    expect(store.getByPayer("0xbob")).toEqual([]);
    expect(store.size()).toBe(1);
  } finally {
    clock.mockRestore();
  }
});

test("receipt archive retains zero max uint256 and arbitrary precision aggregate volume", () => {
  const store = new ReceiptStore({ maxEntries: 3 });
  store.saveReceipt(receipt("0xZero", 0n));
  store.saveReceipt(receipt("0xMax1", MAX));
  store.saveReceipt(receipt("0xMax2", MAX));
  expect(store.getByTxHash("0xzero")?.amountAtomic).toBe(0n);
  expect(store.getByTxHash("0xmax1")?.amountAtomic).toBe(MAX);
  expect(store.getPayerVolume("0xalice")).toBe(2n * MAX);
  expect(store.getPayerVolume("0xalice") > LIMIT).toBe(true);
  expect(store.size()).toBe(3);
});

test("receipt archive retains bigint only input and one amount snapshot", () => {
  const store = new ReceiptStore({ maxEntries: 1 });
  let reads = 0;
  const input = receipt("0xSnapshot", MAX);
  Object.defineProperty(input, "amountAtomic", {
    get() {
      return ++reads === 1 ? MAX : LIMIT;
    },
  });
  store.saveReceipt(input);
  expect(reads).toBe(1);
  expect(store.getByTxHash("0xsnapshot")?.amountAtomic).toBe(MAX);
  for (const invalid of [-1n, 0, 1, "1", null, undefined, false, {}, NaN]) {
    expect(() =>
      store.saveReceipt(receipt("0xInvalid", invalid as unknown as bigint)),
    ).toThrow("Invalid receipt");
    expect(store.getPayerVolume("0xalice")).toBe(MAX);
  }
});

test("receipt archive retains valid expired overwrite and subsequent capacity accounting", () => {
  const clock = spyOn(Date, "now").mockReturnValue(10000);
  try {
    const store = new ReceiptStore({ maxEntries: 2, retentionMs: 1000 });
    store.saveReceipt(receipt("0xFirst", 3n));
    store.saveReceipt(receipt("0xSecond", 4n));
    // 有效金额的已过期同hash覆盖仍按既有契约移除旧记录；不改变保留策略。
    store.saveReceipt(receipt("0xFIRST", MAX, "0xBob", 8000));
    expect(store.getByTxHash("0xfirst")).toBeUndefined();
    expect(store.getByTxHash("0xsecond")?.amountAtomic).toBe(4n);
    expect(store.getByPayer("0xbob")).toEqual([]);
    store.saveReceipt(receipt("0xThird", 5n));
    expect(store.getPayerVolume("0xalice")).toBe(9n);
    expect(store.size()).toBe(2);
  } finally {
    clock.mockRestore();
  }
});

test("volume queries apply retention before summing the payer index", () => {
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  try {
    const store = new ReceiptStore({ retentionMs: 100 });
    store.saveReceipt(receipt("old", 9n, "Alice", 950));
    store.saveReceipt(receipt("new", MAX, "ALICE", 1000));
    clock.mockReturnValue(1050);
    expect(store.getPayerVolume("alice")).toBe(MAX);
    clock.mockReturnValue(1100);
    expect(store.getPayerVolume("Alice")).toBe(0n);
  } finally {
    clock.mockRestore();
  }
});

test("volume queries respect a custom payer view", () => {
  class MerchantStore extends ReceiptStore {
    override getByPayer(payerAddress: string) {
      return super
        .getByPayer(payerAddress)
        .filter((r) => r.network === "local");
    }
  }
  const store = new MerchantStore();
  store.saveReceipt(receipt("other", 20n));
  store.saveReceipt({ ...receipt("local", 7n), network: "local" });
  expect(store.getPayerVolume("0xAlice")).toBe(7n);
});

test("volume queries invoke an instance payer view once with its receiver", () => {
  const store = new ReceiptStore();
  store.saveReceipt(receipt("stored", 11n));
  const original = store.getByPayer;
  const failure = new Error("payer view failed");
  let calls = 0;
  store.getByPayer = function (this: ReceiptStore, payerAddress: string) {
    expect(this).toBe(store);
    calls++;
    if (payerAddress === "throw") throw failure;
    return original.call(this, payerAddress).filter(() => false);
  };

  expect(store.getPayerVolume("0xAlice")).toBe(0n);
  expect(calls).toBe(1);
  expect(() => store.getPayerVolume("throw")).toThrow(failure);
  expect(calls).toBe(2);
});

test("volume queries support subclasses with the inherited payer view", () => {
  class InheritedStore extends ReceiptStore {}
  const store = new InheritedStore();
  store.saveReceipt(receipt("stored", MAX));
  expect(store.getPayerVolume("0xALICE")).toBe(MAX);
});

test("volume queries honor a base prototype payer view and its restoration", () => {
  const store = new ReceiptStore();
  store.saveReceipt(receipt("stored", 7n));
  const original = ReceiptStore.prototype.getByPayer;
  let calls = 0;
  try {
    ReceiptStore.prototype.getByPayer = function (
      this: ReceiptStore,
      payerAddress: string,
    ) {
      expect(this).toBe(store);
      expect(payerAddress).toBe("0xALICE");
      calls++;
      return original.call(this, payerAddress).filter(() => false);
    };
    expect(store.getPayerVolume("0xALICE")).toBe(0n);
    expect(calls).toBe(1);
  } finally {
    ReceiptStore.prototype.getByPayer = original;
  }
  expect(store.getPayerVolume("0xALICE")).toBe(7n);
});
