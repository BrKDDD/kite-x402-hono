import { expect, test } from "bun:test";
import { IdempotencyCache } from "../src/idempotency.js";

const headers = new Headers({ "content-type": "application/json" });

function cachedBody(
  cache: IdempotencyCache,
  key: string,
  now: number,
  fingerprint?: string,
) {
  const state = cache.acquire(key, 1000, now, fingerprint);
  expect(state.status).toBe("cached");
  if (state.status !== "cached") throw new Error("expected cached response");
  return [...state.response.body];
}

test.each([
  ["string", "hello"],
  ["array", [1, 2, 3]],
  ["null", null],
  ["undefined", undefined],
  ["number", 4],
  ["array buffer", new ArrayBuffer(3)],
  ["data view", new DataView(new ArrayBuffer(3))],
])(
  "complete rejects a %s body before corrupting byte accounting",
  (_label, body) => {
    const cache = new IdempotencyCache({ maxBytes: 10 });
    expect(cache.acquire("paid", 1000, 1000, "fp").status).toBe("acquired");
    cache.complete("paid", 200, headers, new Uint8Array([1, 2, 3]), 1000, 1000);
    expect(cache.bytes()).toBe(3);

    expect(() =>
      cache.complete(
        "paid",
        201,
        headers,
        body as unknown as Uint8Array,
        1000,
        1001,
      ),
    ).toThrow("Invalid idempotency response body");

    expect(cache.bytes()).toBe(3);
    expect(Number.isNaN(cache.bytes())).toBe(false);
    expect(cachedBody(cache, "paid", 1002, "fp")).toEqual([1, 2, 3]);

    // A poisoned NaN budget would accept a later body larger than maxBytes.
    expect(cache.acquire("other", 1000, 1003, "other").status).toBe("acquired");
    cache.complete("other", 200, headers, new Uint8Array(50), 1000, 1003);
    expect(cache.acquire("other", 1000, 1004, "other").status).toBe("acquired");
    expect(cache.bytes()).toBe(3);
    expect(cachedBody(cache, "paid", 1005, "fp")).toEqual([1, 2, 3]);
  },
);

test("a rejected body does not reclaim an expired peer or drop the in-flight reservation", () => {
  const cache = new IdempotencyCache({ maxBytes: 100 });
  cache.acquire("old", 10, 1000);
  cache.complete("old", 200, headers, new Uint8Array([9]), 10, 1000);
  expect(cache.acquire("live", 1000, 1005).status).toBe("acquired");

  expect(() =>
    cache.complete(
      "live",
      200,
      headers,
      "nope" as unknown as Uint8Array,
      1000,
      1010,
    ),
  ).toThrow("Invalid idempotency response body");

  // size() does not reclaim, so the expired peer is still retained after the rejection.
  expect(cache.size()).toBe(2);
  expect(cache.bytes()).toBe(1);
  // The reservation is still held. This acquire reclaims the expired peer.
  expect(cache.acquire("live", 1000, 1010).status).toBe("in_flight");
  expect(cache.size()).toBe(1);
});

test("complete on a missing key stays a no-op even when the body is not bytes", () => {
  const cache = new IdempotencyCache();
  expect(() =>
    cache.complete(
      "missing",
      200,
      headers,
      "hello" as unknown as Uint8Array,
      1000,
      1000,
    ),
  ).not.toThrow();
  expect(cache.size()).toBe(0);
  expect(cache.bytes()).toBe(0);
});

test("Buffer and Uint8Array bodies are still copied and counted", () => {
  const cache = new IdempotencyCache({ maxBytes: 100 });
  cache.acquire("buf", 1000, 1000);
  cache.complete("buf", 200, headers, Buffer.from([4, 5, 6]), 1000, 1000);
  expect(cache.bytes()).toBe(3);
  expect(cachedBody(cache, "buf", 1001)).toEqual([4, 5, 6]);

  cache.acquire("arr", 1000, 1000);
  cache.complete("arr", 200, headers, new Uint8Array([7, 8]), 1000, 1000);
  expect(cache.bytes()).toBe(5);
  expect(cachedBody(cache, "arr", 1001)).toEqual([7, 8]);
});
