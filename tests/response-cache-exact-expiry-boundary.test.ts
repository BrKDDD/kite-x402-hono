import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { ResponseCacheStore } from "../src/response-caching.js";

// get() treats an entry as live while now <= expiresAt (it only drops entries
// with now > expiresAt). A write must apply the same rule when it reclaims
// lapsed entries, otherwise a successful set() deletes paid responses that a
// get() at the same instant would still return.
const T0 = 1_700_000_000_000;
const MIB = 1024 * 1024;

afterEach(() => setSystemTime());

describe("ResponseCacheStore exact expiry boundary on writes", () => {
  test("a successful unrelated write keeps an entry whose deadline equals now", () => {
    setSystemTime(T0);
    const cache = new ResponseCacheStore({ defaultTtlSeconds: 60 });
    cache.set("edge", "A", 200, {}, 0.02); // deadline is exactly T0 + 20
    cache.set("live", "L", 200);

    setSystemTime(T0 + 20);
    expect(cache.get("edge")?.body).toBe("A");
    cache.set("other", "B", 200);
    expect(cache.get("edge")?.body).toBe("A");
    expect(cache.get("live")?.body).toBe("L");
    expect(cache.get("other")?.body).toBe("B");
  });

  test("the boundary entry expires one millisecond later, including via a write", () => {
    setSystemTime(T0);
    const cache = new ResponseCacheStore({ defaultTtlSeconds: 60 });
    cache.set("edge", "A", 200, {}, 0.02);

    setSystemTime(T0 + 21);
    expect(cache.get("edge")).toBeNull();

    setSystemTime(T0);
    const second = new ResponseCacheStore({ defaultTtlSeconds: 60 });
    second.set("edge", "A", 200, {}, 0.02);
    setSystemTime(T0 + 21);
    second.set("other", "B", 200);
    expect(second.get("edge")).toBeNull();
  });

  test("a boundary entry still occupies a maxEntries slot", () => {
    setSystemTime(T0);
    const cache = new ResponseCacheStore({
      defaultTtlSeconds: 60,
      maxEntries: 2,
    });
    cache.set("live", "L", 200);
    cache.set("edge", "A", 200, {}, 0.02);

    setSystemTime(T0 + 20);
    cache.set("new", "N", 200);
    // Both retained entries are still live, so the full cache evicts its oldest
    // entry ("live") by capacity. Treating the boundary entry as lapsed would
    // instead drop "edge" and keep "live".
    expect(cache.get("edge")?.body).toBe("A");
    expect(cache.get("live")).toBeNull();
    expect(cache.get("new")?.body).toBe("N");
  });

  test("a boundary entry still counts toward the 32 MiB byte budget", () => {
    setSystemTime(T0);
    const cache = new ResponseCacheStore({
      defaultTtlSeconds: 60,
      maxEntries: 100,
    });
    const big = "x".repeat(MIB);
    cache.set("edge", big, 200, {}, 0.02);
    for (let i = 0; i < 31; i++) cache.set(`live${i}`, big, 200);

    setSystemTime(T0 + 20);
    // 32 live MiB-sized entries fill the budget; adding another must be rejected
    // and must leave the boundary entry readable.
    expect(() => cache.set("overflow", big, 200)).toThrow(/32 MiB/);
    expect(cache.get("edge")?.body).toBe(big);

    // One millisecond past the deadline the same entry is reclaimed and the
    // write fits.
    setSystemTime(T0 + 21);
    expect(() => cache.set("overflow", big, 200)).not.toThrow();
    expect(cache.get("edge")).toBeNull();
  });

  test("overwriting the boundary entry itself replaces it normally", () => {
    setSystemTime(T0);
    const cache = new ResponseCacheStore({ defaultTtlSeconds: 60 });
    cache.set("edge", "A", 200, {}, 0.02);

    setSystemTime(T0 + 20);
    cache.set("edge", "A2", 200, {}, 0.02);
    expect(cache.get("edge")?.body).toBe("A2");
    setSystemTime(T0 + 40);
    expect(cache.get("edge")?.body).toBe("A2");
    setSystemTime(T0 + 41);
    expect(cache.get("edge")).toBeNull();
  });
});
