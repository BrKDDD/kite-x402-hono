import { expect, spyOn, test } from "bun:test";
import {
  PaymentAuthCache,
  type CachedAuthEntry,
} from "../src/cache/payment-auth-cache.js";

type Observation = { key: string; entry: CachedAuthEntry; access: number };

// 参考实现使用数组和访问序号选出淘汰对象，不依赖生产 Map 的插入顺序。
class AccessHistory {
  rows: Observation[] = [];
  private readings: number[] = [0];
  private sequence = 0;

  constructor(
    private ttl: number,
    private capacity: number,
  ) {}

  private time(observed: number): number {
    if (!Number.isFinite(observed) || observed < 0)
      throw new Error("Invalid auth cache clock");
    this.readings.push(observed);
    return this.readings.reduce((latest, value) => Math.max(latest, value));
  }

  set(key: string, payer: string, scheme: string, observed: number): void {
    const verifiedAt = this.time(observed);
    const expiresAt = verifiedAt + this.ttl;
    if (!Number.isSafeInteger(expiresAt))
      throw new Error("Invalid cache expiry");
    let candidates = this.rows.filter((row) => row.key !== key);
    // size() 是物理条数：只有读取该键或容量压力才清理过期数据。
    if (candidates.length >= this.capacity)
      candidates = candidates.filter((row) => row.entry.expiresAt > verifiedAt);
    if (candidates.length >= this.capacity) {
      const oldest = Math.min(...candidates.map((row) => row.access));
      candidates = candidates.filter((row) => row.access !== oldest);
    }
    this.rows = [
      ...candidates,
      {
        key,
        access: ++this.sequence,
        entry: { payerAddress: payer, scheme, verifiedAt, expiresAt },
      },
    ];
  }

  get(key: string, observed: number): CachedAuthEntry | null {
    const now = this.time(observed);
    const row = this.rows.find((candidate) => candidate.key === key);
    if (!row) return null;
    if (row.entry.expiresAt <= now) {
      this.rows = this.rows.filter((candidate) => candidate !== row);
      return null;
    }
    row.access = ++this.sequence;
    return { ...row.entry };
  }
}

for (const capacity of [1, 2, 5]) {
  for (const seed of [0x10203040, 0x76543210]) {
    test(`auth cache access-history model: capacity=${capacity}, seed=${seed}`, () => {
      const ttl = 17;
      let observed = 1000;
      let random = seed;
      const next = () => {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        return random;
      };
      const cache = new PaymentAuthCache(ttl, capacity);
      const model = new AccessHistory(ttl, capacity);
      const clock = spyOn(Date, "now").mockImplementation(() => observed);
      let context = "prelude";
      const compareSize = () => {
        expect(cache.size(), context).toBe(model.rows.length);
        expect(cache.size(), context).toBeLessThanOrEqual(capacity);
      };
      const put = (key: string, payer: string, scheme = "x402") => {
        model.set(key, payer, scheme, observed);
        cache.set(key, payer, scheme);
        compareSize();
      };
      const get = (key: string) => {
        const expected = model.get(key, observed);
        const actual = cache.get(key);
        expect(actual, context).toEqual(expected);
        // 返回值属于调用方，修改快照不应改变下一次读取或淘汰对象。
        if (actual) {
          actual.payerAddress = "changed-snapshot";
          actual.scheme = "changed-snapshot";
          actual.verifiedAt = -1;
          actual.expiresAt = -1;
        }
        compareSize();
      };
      try {
        put("", "payer-empty");
        for (let i = 1; i < capacity; i++) put(`key-${i}`, `payer-${i}`);
        get("");
        put("replacement", "payer-replacement", "exact");
        get("");
        observed += ttl;
        // 恰好到期的旧项与新写入混合；读取顺序必须共同作用于两个实现。
        put("at-deadline", "payer-new");
        get("replacement");
        get("at-deadline");
        observed -= 9;
        get("at-deadline");

        for (let step = 0; step < 600; step++) {
          context = `capacity=${capacity}, seed=${seed}, step=${step}`;
          // 同时保留时钟回拨、相等、到期和前进路径，避免真实睡眠。
          observed += [0, 1, -5, ttl, ttl + 1][next() % 5]!;
          const keyIndex = next() % (capacity + 3);
          const key = keyIndex === 0 ? "" : `key-${keyIndex}`;
          const action = next() % 7;
          if (action < 3) {
            put(key, `payer-${step}`, action === 0 ? "exact" : "x402");
          } else if (action < 5) {
            get(key);
          } else if (action === 5) {
            const valid = observed;
            // 时钟读取失败不应改变内容、访问序号或之前观察到的有效时间。
            for (const invalid of [NaN, Infinity, -Infinity, -1]) {
              observed = invalid;
              expect(() => model.get(key, observed)).toThrow(
                "Invalid auth cache clock",
              );
              expect(() => cache.get(key)).toThrow("Invalid auth cache clock");
              expect(() =>
                model.set(key, "not-written", "x402", observed),
              ).toThrow("Invalid auth cache clock");
              expect(() => cache.set(key, "not-written")).toThrow(
                "Invalid auth cache clock",
              );
              compareSize();
            }
            observed = valid;
          } else {
            // 重复读取缺失键仍会观察时间，但不能刷新任何真实记录的访问顺序。
            get("never-written");
          }
          if (step % 31 === 0) {
            for (const probe of ["", "replacement", "at-deadline", key])
              get(probe);
          }
        }
        context = "final expiry and rollback";
        observed += 10_000;
        for (const row of [...model.rows]) get(row.key);
        expect(cache.size()).toBe(0);
        observed -= 100;
        put("", "after-expiry");
        get("");
      } finally {
        clock.mockRestore();
      }
    });
  }
}
