import { expect, test } from "bun:test";
import { ReceiptMemoryCache } from "../src/services/receiptMemoryCache.js";
const receipt = (receiptId: unknown, payer: unknown = "alice") => ({
  receiptId,
  payer,
  amount: 1n,
  timestamp: 0,
});
const values: Array<[string, unknown]> = [
  ["JSON boolean", true],
  ["JSON integer", 1],
  ["JSON object", {}],
  ["JSON array", []],
  ["boxed string", new String("alice")],
  ["bigint", 1n],
  ["symbol", Symbol("fixture")],
  ["callable", () => "alice"],
];
test.each(values)(
  "rejects %s payer without evicting an existing receipt",
  (_label, payer) => {
    const cache = new ReceiptMemoryCache(1000, 1, () => 0);
    cache.set("old", receipt("old") as never);
    // 非法记录不能占用唯一容量，也不能替换已有的调用方已核验回执。
    expect(() => cache.set("new", receipt("new", payer) as never)).toThrow(
      "Invalid receipt or TTL",
    );
    expect(cache.get("old")).toEqual(receipt("old") as never);
    expect(cache.get("new")).toBeNull();
    // 同一个 key 的无效替换也须在修改原回执前拒绝。
    expect(() => cache.set("old", receipt("old", payer) as never)).toThrow(
      "Invalid receipt or TTL",
    );
    expect(cache.get("old")).toEqual(receipt("old") as never);
  },
);
test.each(values)(
  "rejects %s receipt key even when record identifier shares its identity",
  (_label, key) => {
    const cache = new ReceiptMemoryCache(1000, 1, () => 0);
    cache.set("old", receipt("old") as never);
    // 引用相等只能证明两个值相同，不能代替公开接口要求的字符串边界。
    expect(() => cache.set(key as never, receipt(key) as never)).toThrow(
      "Invalid receipt or TTL",
    );
    expect(cache.get("old")).toEqual(receipt("old") as never);
    expect(cache.get(key as never)).toBeNull();
  },
);
test("ordinary primitive strings retain LRU and readback isolation", () => {
  const cache = new ReceiptMemoryCache(1000, 2, () => 0);
  const input = receipt("a") as never;
  cache.set("a", input);
  cache.set("b", receipt("b", "bob") as never);
  const readback = cache.get("a")!;
  readback.payer = "changed";
  cache.set("c", receipt("c", "carol") as never);
  expect(cache.get("a")!.payer).toBe("alice");
  expect(cache.has("b")).toBe(false);
  expect(cache.has("c")).toBe(true);
});
test("existing empty-string and mismatched-identifier rejections remain atomic", () => {
  const cache = new ReceiptMemoryCache(1000, 1, () => 0);
  cache.set("old", receipt("old") as never);
  expect(() => cache.set("", receipt("") as never)).toThrow(
    "Invalid receipt or TTL",
  );
  expect(() => cache.set("new", receipt("different") as never)).toThrow(
    "Invalid receipt or TTL",
  );
  expect(() => cache.set("new", receipt("new", "") as never)).toThrow(
    "Invalid receipt or TTL",
  );
  expect(cache.get("old")).toEqual(receipt("old") as never);
});

test("512-character primitive identifiers retain the existing length boundary", () => {
  const cache = new ReceiptMemoryCache(1000, 1, () => 0);
  const key = "r".repeat(512),
    payer = "p".repeat(512);
  cache.set(key, receipt(key, payer) as never);
  expect(cache.get(key)).toEqual(receipt(key, payer) as never);
  expect(() => cache.set(key + "r", receipt(key + "r") as never)).toThrow(
    "Invalid receipt or TTL",
  );
  expect(() => cache.set(key, receipt(key, payer + "p") as never)).toThrow(
    "Invalid receipt or TTL",
  );
  expect(cache.get(key)).toEqual(receipt(key, payer) as never);
});
