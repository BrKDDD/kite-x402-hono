import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { ResponseCacheStore } from "../src/response-caching.js";

afterEach(() => {
  mock.restore();
});

test("response cache keeps its inclusive read deadline", () => {
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 1 });
  cache.set("paid", "receipt", 200);
  clock.mockReturnValue(2000);
  expect(cache.get("paid")?.body).toBe("receipt");
  clock.mockReturnValue(2001);
  expect(cache.get("paid")).toBeNull();
});

test("a later peer read prevents expired paid data returning after rollback", () => {
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 1 });
  cache.set("short", "stale", 200);
  cache.set("long", "live", 200, {}, 10);
  clock.mockReturnValue(2100);
  expect(cache.get("long")?.body).toBe("live");
  clock.mockReturnValue(1800);
  expect(cache.get("short")).toBeNull();
  expect(cache.get("long")?.body).toBe("live");
});

test("a cache miss also observes time before a later rollback", () => {
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 1 });
  cache.set("paid", "stale", 200);
  clock.mockReturnValue(2100);
  expect(cache.get("missing")).toBeNull();
  clock.mockReturnValue(1800);
  expect(cache.get("paid")).toBeNull();
});

test("a write after rollback retains a full TTL from observed time", () => {
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 1 });
  cache.set("observer", "live", 200);
  clock.mockReturnValue(500);
  const written = cache.set("paid", "new", 200);
  expect(written.createdAt).toBe(1000);
  expect(written.expiresAt).toBe(2000);
  clock.mockReturnValue(1600);
  expect(cache.get("paid")?.body).toBe("new");
});

test("clear drops records without rewinding the observed clock", () => {
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 1 });
  cache.set("old", "old", 200);
  cache.clear();
  clock.mockReturnValue(500);
  const written = cache.set("paid", "new", 200);
  expect(written.createdAt).toBe(1000);
  clock.mockReturnValue(1600);
  expect(cache.get("paid")?.body).toBe("new");
  expect(cache.get("old")).toBeNull();
});

test("rollback cleanup reclaims expired peers before evicting a live response", () => {
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const cache = new ResponseCacheStore({
    defaultTtlSeconds: 1,
    maxEntries: 2,
  });
  // 先插入长寿命响应，确保旧时钟会错误地按FIFO淘汰它而保留已过期节点。
  cache.set("long", "live", 200, {}, 10);
  cache.set("short", "stale", 200);
  clock.mockReturnValue(2100);
  expect(cache.get("long")?.body).toBe("live");
  clock.mockReturnValue(1800);
  cache.set("new", "new", 200);
  expect(cache.get("long")?.body).toBe("live");
  expect(cache.get("short")).toBeNull();
  expect(cache.get("new")?.body).toBe("new");
});

test("nonfinite observations are rejected without poisoning later cache reads", () => {
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 1 });
  cache.set("paid", "live", 200);
  for (const invalid of [NaN, Infinity, -Infinity]) {
    clock.mockReturnValue(invalid);
    expect(() => cache.get("paid")).toThrow("Invalid cache time");
    expect(() => cache.get("missing")).toThrow("Invalid cache time");
    expect(() => cache.set("paid", "replace", 200)).toThrow(
      "Invalid cache time",
    );
  }
  clock.mockReturnValue(1001);
  expect(cache.get("paid")?.body).toBe("live");
});

test("finite negative and fractional observations preserve exact deadlines", () => {
  const clock = spyOn(Date, "now").mockReturnValue(-1.5);
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 0.01 });
  const written = cache.set("paid", "live", 200);
  expect(written.createdAt).toBe(-1.5);
  expect(written.expiresAt).toBe(8.5);
  clock.mockReturnValue(8.49);
  expect(cache.get("paid")?.body).toBe("live");
  clock.mockReturnValue(8.5);
  expect(cache.get("paid")?.body).toBe("live");
  clock.mockReturnValue(8.5001);
  expect(cache.get("paid")).toBeNull();
});
