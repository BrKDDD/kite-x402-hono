import { expect, test } from "bun:test";
import { ReceiptMemoryCache, type CachedReceipt } from "../src/index.js";

const receipt = (id: string, value = 1): CachedReceipt => ({
  receiptId: id,
  payer: `payer-${value % 3}`,
  amount: BigInt(value),
  timestamp: value,
});

// 故意使用数组扫描和移动，与生产到期堆独立；只描述既有公开 TTL/LRU 契约。
class ScanCache {
  private rows: { id: string; data: CachedReceipt; deadline: number }[] = [];
  private observed = 0;

  constructor(
    private readonly capacity: number,
    private readonly clock: () => number,
  ) {}

  private now(): number {
    this.observed = Math.max(this.observed, this.clock());
    return this.observed;
  }

  set(id: string, data: CachedReceipt, ttl: number): void {
    const now = this.now();
    this.rows = this.rows.filter((r) => r.deadline > now && r.id !== id);
    if (this.rows.length >= this.capacity) this.rows.shift();
    this.rows.push({ id, data: { ...data }, deadline: now + ttl });
  }

  get(id: string): CachedReceipt | null {
    const row = this.rows.find((r) => r.id === id);
    if (!row) return null;
    const now = this.now();
    this.rows = this.rows.filter((r) => r !== row);
    if (row.deadline <= now) return null;
    this.rows.push(row);
    return { ...row.data };
  }

  has(id: string): boolean {
    return this.get(id) !== null;
  }
}

test.each([1, 3, 17])(
  "receipt expiry index matches scan model at capacity %i",
  (capacity) => {
    for (const initialSeed of [7, 19, 2026]) {
      let random = initialSeed;
      const next = () => {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        return random;
      };
      let now = 100;
      const cache = new ReceiptMemoryCache(20, capacity, () => now);
      const model = new ScanCache(capacity, () => now);
      for (let step = 0; step < 600; step++) {
        now = Math.max(0, now + (next() % 17) - 4);
        const id = `receipt-${next() % (capacity + 5)}`;
        const operation = next() % 5;
        if (operation < 3) {
          const data = receipt(id, next() % 10000);
          const ttl = 1 + (next() % 40);
          cache.set(id, data, ttl);
          model.set(id, data, ttl);
          // 调用方修改输入不能改变已存快照。
          data.payer = "changed-after-set";
        } else if (operation === 3) {
          const actual = cache.get(id);
          expect(actual).toEqual(model.get(id));
          if (actual) actual.payer = "changed-after-get";
        } else expect(cache.has(id)).toBe(model.has(id));
      }
      for (let id = 0; id < capacity + 5; id++)
        expect(cache.get(`receipt-${id}`)).toEqual(model.get(`receipt-${id}`));
    }
  },
);

test("receipt expiry is independent of refreshed LRU order", () => {
  let now = 100;
  const cache = new ReceiptMemoryCache(100, 3, () => now);
  cache.set("long", receipt("long"), 100);
  cache.set("short", receipt("short"), 5);
  cache.set("middle", receipt("middle"), 7);
  expect(cache.has("short")).toBe(true);
  now = 105;
  cache.set("new", receipt("new"), 50);
  expect(cache.get("short")).toBeNull();
  expect(cache.get("long")).not.toBeNull();
  now = 107;
  cache.set("latest", receipt("latest"), 50);
  expect(cache.get("middle")).toBeNull();
  expect(cache.get("long")).not.toBeNull();
  expect(cache.get("new")).not.toBeNull();
  expect(cache.get("latest")).not.toBeNull();
});

test("receipt replacement removes old deadlines in both directions", () => {
  let now = 0;
  const cache = new ReceiptMemoryCache(100, 5, () => now);
  const model = new ScanCache(5, () => now);
  const put = (id: string, ttl: number) => {
    cache.set(id, receipt(id), ttl);
    model.set(id, receipt(id), ttl);
  };
  for (const [i, id] of ["a", "b", "c", "d", "e"].entries())
    put(id, (i + 1) * 10);
  put("a", 100);
  put("d", 1);
  put("c", 2);
  put("e", 200);
  for (const at of [1, 2, 10, 20, 50, 100, 200]) {
    now = at;
    put(`new-${at}`, 150);
    for (const id of ["a", "b", "c", "d", "e", `new-${at}`])
      expect(cache.get(id)).toEqual(model.get(id));
  }
});

test("receipt retention collections stay bounded through replacements and evictions", () => {
  let now = 100;
  const capacity = 32;
  const cache = new ReceiptMemoryCache(10000, capacity, () => now);
  for (let i = 0; i < 5000; i++) {
    const id = i % 3 === 0 ? `new-${i}` : `shared-${i % 8}`;
    cache.set(id, receipt(id), 1 + (i % 100));
    if (i % 11 === 0) now++;
    if (i % 7 === 0) cache.get(`shared-${i % 8}`);
    // 只检查内存上界；不读取堆顺序或把生产算法作为参考模型。
    for (const value of Object.values(cache)) {
      if (value instanceof Map)
        expect(value.size).toBeLessThanOrEqual(capacity);
      if (Array.isArray(value))
        expect(value.length).toBeLessThanOrEqual(capacity);
    }
  }
  now += 10000;
  cache.set("last", receipt("last"));
  expect(cache.get("last")).toEqual(receipt("last"));
  for (const value of Object.values(cache)) {
    if (value instanceof Map) expect(value.size).toBe(1);
    if (Array.isArray(value)) expect(value.length).toBe(1);
  }
});

test("receipt invalid writes and caller mutation retain existing copied values", () => {
  const cache = new ReceiptMemoryCache(10, 1, () => 100);
  const input = receipt("kept", 3);
  cache.set("kept", input);
  input.payer = "mutated";
  const output = cache.get("kept")!;
  output.amount = 9n;
  expect(() => cache.set("new", receipt("new"), 0)).toThrow();
  expect(() =>
    cache.set("kept", { ...receipt("kept"), amount: "-1" }),
  ).toThrow();
  expect(cache.get("new")).toBeNull();
  expect(cache.get("kept")).toEqual(receipt("kept", 3));
});

test("receipt expiry preserves invalid-clock rejection and monotonic boundaries", () => {
  let now = 100;
  const cache = new ReceiptMemoryCache(10, 2, () => now);
  cache.set("first", receipt("first"));
  now = NaN;
  expect(() => cache.get("first")).toThrow();
  expect(() => cache.set("new", receipt("new"))).toThrow();
  // 缺失键原本不读取时钟；优化不能附带改变这个行为。
  expect(cache.get("missing")).toBeNull();
  now = 110;
  expect(cache.get("first")).toBeNull();
  now = 105;
  cache.set("second", receipt("second"));
  now = 119;
  expect(cache.get("second")).not.toBeNull();
  now = 120;
  expect(cache.get("second")).toBeNull();
});
