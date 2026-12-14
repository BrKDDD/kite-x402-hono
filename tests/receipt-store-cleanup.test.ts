import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { ReceiptStore, type StoredReceipt } from "../src/receipt-store.js";

const NOW = 1_700_000_000_000;
const SVC = "0xService";

function receipt(i: number, at = NOW): StoredReceipt {
  return {
    txHash: `0x${i.toString(16).padStart(8, "0")}`,
    requestId: `r${i}`,
    payerAddress: `0x${(i % 50).toString(16).padStart(4, "0")}`,
    recipientAddress: SVC,
    amountAtomic: BigInt(i + 1),
    network: "eip155:2368",
    timestampMs: at,
  };
}

describe("ReceiptStore cleanup does not scale with retained entries", () => {
  beforeEach(() => setSystemTime(NOW));
  afterEach(() => setSystemTime());

  test("read cost stays flat as the store fills", () => {
    const small = new ReceiptStore({
      maxEntries: 6_000,
      retentionMs: 7 * 24 * 3600_000,
    });
    const large = new ReceiptStore({
      maxEntries: 6_000,
      retentionMs: 7 * 24 * 3600_000,
    });
    for (let i = 0; i < 100; i++) small.saveReceipt(receipt(i));
    for (let i = 0; i < 5_000; i++) large.saveReceipt(receipt(i));

    const hashes = Array.from({ length: 100 }, (_, i) => receipt(i).txHash);
    const ops = 4_000;
    const measure = (store: ReceiptStore) => {
      const start = Bun.nanoseconds();
      for (let i = 0; i < ops; i++)
        store.getByTxHash(hashes[i % hashes.length]!);
      return Bun.nanoseconds() - start;
    };

    measure(small);
    measure(large);
    const ratios = Array.from({ length: 7 }, (_, i) => {
      if (i % 2 === 0) {
        const smallNs = measure(small);
        return measure(large) / smallNs;
      }
      const largeNs = measure(large);
      return largeNs / measure(small);
    }).sort((a, b) => a - b);

    // With a full scan the 50x larger store costs ~50x more. A constant-time
    // lookup keeps the median near 1 even with timing outliers on CI.
    expect(ratios[3]!).toBeLessThan(5);
  });

  test("retention still removes expired entries on every read path", () => {
    const saved = receipt(1);
    const byHash = new ReceiptStore({ retentionMs: 100 });
    const byPayer = new ReceiptStore({ retentionMs: 100 });
    const bySize = new ReceiptStore({ retentionMs: 100 });
    for (const store of [byHash, byPayer, bySize]) {
      store.saveReceipt(saved);
      expect(store.size()).toBe(1);
    }

    // Use separate stores so each read is the first to observe expiry.
    setSystemTime(NOW + 100);
    expect(byHash.getByTxHash(saved.txHash)).toBeUndefined();
    expect(byPayer.getByPayer(saved.payerAddress)).toEqual([]);
    expect(bySize.size()).toBe(0);
  });

  test("a save overwrites the same txHash without duplicating its expiry entry", () => {
    const store = new ReceiptStore({ retentionMs: 100 });
    store.saveReceipt({
      ...receipt(1, NOW),
      txHash: "0xdup",
      requestId: "old",
    });
    store.saveReceipt({
      ...receipt(2, NOW + 50),
      txHash: "0xdup",
      requestId: "new",
    });

    setSystemTime(NOW + 100);
    expect(store.getByTxHash("0xdup")?.requestId).toBe("new");
    expect(store.size()).toBe(1);
  });

  test("out-of-order timestamps still expire the earliest receipt first", () => {
    const store = new ReceiptStore({ retentionMs: 100 });
    // Insert newest first, then older ones — the heap must reorder by deadline.
    store.saveReceipt({ ...receipt(1, NOW), txHash: "0xnewest" });
    store.saveReceipt({ ...receipt(2, NOW - 80), txHash: "0xoldest" });
    store.saveReceipt({ ...receipt(3, NOW - 40), txHash: "0xmiddle" });

    expect(store.size()).toBe(3);
    setSystemTime(NOW + 20);
    expect(store.getByTxHash("0xoldest")).toBeUndefined();
    expect(store.getByTxHash("0xmiddle")?.requestId).toBe("r3");
    setSystemTime(NOW + 60);
    expect(store.getByTxHash("0xmiddle")).toBeUndefined();
    expect(store.getByTxHash("0xnewest")?.requestId).toBe("r1");
  });

  test("overwriting the earliest-deadline receipt leaves no stale heap root", () => {
    const store = new ReceiptStore({ retentionMs: 100 });
    store.saveReceipt({ ...receipt(9, NOW - 80), txHash: "0xroot" });
    const other = receipt(10);
    store.saveReceipt(other);
    // The previous deadline must not evict the replacement.
    store.saveReceipt({
      ...receipt(9, NOW + 50),
      txHash: "0xroot",
      requestId: "replacement",
    });

    setSystemTime(NOW + 20);
    expect(store.getByTxHash("0xroot")?.requestId).toBe("replacement");
    expect(store.getByTxHash(other.txHash)).toBeDefined();
    setSystemTime(NOW + 100);
    expect(store.getByTxHash(other.txHash)).toBeUndefined();
    expect(store.size()).toBe(1);
  });
});
