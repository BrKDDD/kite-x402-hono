import { expect, test } from "bun:test";
import { ResponseCacheStore } from "../src/response-caching.js";

test("default TTL getter is read once and the validated value is installed", () => {
  let reads = 0;
  const cache = new ResponseCacheStore({
    get defaultTtlSeconds() {
      reads++;
      return reads < 3 ? 60 : Number.NaN;
    },
  });

  const written = cache.set("paid", "receipt", 200);
  expect(written.expiresAt - written.createdAt).toBe(60_000);
  expect(cache.get("paid")?.body).toBe("receipt");
  expect(reads).toBe(1);
});

test("maxEntries getter is read once and the validated capacity is installed", () => {
  let reads = 0;
  const cache = new ResponseCacheStore({
    defaultTtlSeconds: 60,
    get maxEntries() {
      reads++;
      return reads < 3 ? 2 : 0;
    },
  });

  cache.set("a", "1", 200);
  cache.set("b", "2", 200);
  cache.set("c", "3", 200);

  expect(cache.get("a")).toBeNull();
  expect(cache.get("b")?.body).toBe("2");
  expect(cache.get("c")?.body).toBe("3");
  expect(reads).toBe(1);
});

test("invalid earlier options fail before later option getters are consulted", () => {
  let maxReads = 0;
  expect(
    () =>
      new ResponseCacheStore({
        get defaultTtlSeconds() {
          return 60;
        },
        get maxEntries() {
          maxReads++;
          return 0;
        },
      }),
  ).toThrow("Invalid cache limits");
  expect(maxReads).toBe(1);

  let skippedReads = 0;
  expect(
    () =>
      new ResponseCacheStore({
        get defaultTtlSeconds() {
          return 0;
        },
        get maxEntries() {
          skippedReads++;
          return 2;
        },
      }),
  ).toThrow("Invalid cache limits");
  expect(skippedReads).toBe(0);
});

test("a default TTL whose millisecond value overflows is rejected at construction", () => {
  for (const defaultTtlSeconds of [1e308, Number.MAX_VALUE]) {
    expect(() => new ResponseCacheStore({ defaultTtlSeconds })).toThrow(
      "Invalid cache limits",
    );
  }
});
