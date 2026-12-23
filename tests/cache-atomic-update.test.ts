import { expect, test } from "bun:test";
import { ResponseCacheStore } from "../src/response-caching.js";

test("an invalid replacement preserves the previous response", () => {
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 60 });
  cache.set("paid", "original", 200);
  for (const ttl of [0, -1, NaN, Infinity]) {
    expect(() => cache.set("paid", "replacement", 200, {}, ttl)).toThrow();
    expect(cache.get("paid")?.body).toBe("original");
  }
});

test("coercible TTL overrides cannot replace a cached response", () => {
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 60 });
  const original = cache.set("paid", "original", 200);
  for (const ttl of ["60", true, [30], 1n, Number.MAX_VALUE]) {
    expect(() =>
      cache.set("paid", "replacement", 201, {}, ttl as number),
    ).toThrow("Invalid cache TTL");
    expect(cache.get("paid")).toEqual(original);
  }
});

test("a nonnumeric TTL cannot invoke coercion or evict a live entry", () => {
  const cache = new ResponseCacheStore({
    defaultTtlSeconds: 60,
    maxEntries: 1,
  });
  const original = cache.set("paid", "original", 200);
  let conversions = 0;
  const ttl = {
    valueOf() {
      conversions++;
      return 30;
    },
  };
  expect(() =>
    cache.set("other", "new", 200, {}, ttl as unknown as number),
  ).toThrow("Invalid cache TTL");
  expect(conversions).toBe(0);
  expect(cache.get("paid")).toEqual(original);
  expect(cache.get("other")).toBeNull();
});

test("omitted and fractional numeric TTLs keep their expected duration", () => {
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 60 });
  const regular = cache.set("a", "default", 200, {}, undefined);
  const short = cache.set("b", "short", 200, {}, 0.125);
  expect(regular.expiresAt - regular.createdAt).toBe(60_000);
  expect(short.expiresAt - short.createdAt).toBe(125);
});

test("invalid insertion into a full cache cannot evict another response", () => {
  const cache = new ResponseCacheStore({
    defaultTtlSeconds: 60,
    maxEntries: 1,
  });
  cache.set("", "original", 200);
  expect(() => cache.set("other", "bad", 200, {}, 0)).toThrow();
  expect(cache.get("")?.body).toBe("original");
  cache.set("other", "valid", 201);
  expect(cache.get("")).toBeNull();
  expect(cache.get("other")?.body).toBe("valid");
});

test("successful replacements retain copied headers and results", () => {
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 60 });
  cache.set("paid", "old", 200);
  const replacement = cache.set(
    "paid",
    "new",
    201,
    { "content-type": "text/plain" },
    10,
  );
  replacement.body = "mutated";
  expect(cache.get("paid")?.body).toBe("new");
  expect(cache.get("paid")?.headers["content-type"]).toBe("text/plain");
});

test("invalid TTL values are rejected before cache state changes", () => {
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 60 });
  cache.set("paid", "original", 200);

  for (const ttl of [0, -1, NaN, Infinity]) {
    expect(() => cache.set("paid", "replacement", 200, {}, ttl)).toThrow();
    expect(cache.get("paid")?.body).toBe("original");
  }
});
