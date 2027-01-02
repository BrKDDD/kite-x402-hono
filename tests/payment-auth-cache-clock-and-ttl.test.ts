import { expect, test } from "bun:test";
import { PaymentAuthCache } from "../src/cache/payment-auth-cache.js";

function withClock(run: (setNow: (ms: number) => void) => void) {
  const original = Date.now;
  let now = 1000;
  Date.now = () => now;
  try {
    run((ms) => {
      now = ms;
    });
  } finally {
    Date.now = original;
  }
}

test("constructor rejects sub-integer and unsafe TTL values", () => {
  for (const invalidTtl of [1e-5, 0.5, Number.MAX_VALUE]) {
    expect(() => new PaymentAuthCache(invalidTtl, 10)).toThrow("Invalid");
  }
});

test("constructor rejects non-positive and non-integer capacity values", () => {
  for (const invalidCapacity of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    expect(() => new PaymentAuthCache(100, invalidCapacity)).toThrow("Invalid");
  }
});

test("clock rollback cannot revive an expired authorization and invalid clocks fail closed", () => {
  withClock((setNow) => {
    const cache = new PaymentAuthCache(100, 10);
    cache.set("k", "alice");
    cache.set("obs", "bob");

    setNow(1200);
    expect(cache.get("obs")).toBeNull();

    setNow(1050);
    expect(cache.get("k")).toBeNull();

    setNow(Number.NaN);
    expect(() => cache.get("k")).toThrow("Invalid auth cache clock");
    expect(() => cache.set("x", "carol")).toThrow("Invalid auth cache clock");

    setNow(-1);
    expect(() => cache.get("k")).toThrow("Invalid auth cache clock");
  });
});

test("overflowing expiry throws before overwriting an existing live cache entry", () => {
  withClock((setNow) => {
    const cache = new PaymentAuthCache(Number.MAX_SAFE_INTEGER, 10);
    setNow(0);
    cache.set("k", "alice");

    setNow(10);
    expect(() => cache.set("k", "bob")).toThrow("Invalid cache expiry");
    expect(cache.get("k")?.payerAddress).toBe("alice");
  });
});
