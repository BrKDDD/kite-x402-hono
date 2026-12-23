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

const invalidValues: unknown[] = [
  17,
  true,
  {},
  [],
  new String("value"),
  1n,
  Symbol("value"),
  () => "value",
  null,
  undefined,
];

test("non-string keys are rejected before replacing or evicting an entry", () => {
  for (const value of invalidValues) {
    const cache = new PaymentAuthCache(60000, 1);
    cache.set("live", "alice");
    expect(() => cache.set(value as never, "bob")).toThrow(
      "Invalid auth cache entry",
    );
    expect(cache.get(value as never)).toBeNull();
    expect(cache.get("live")?.payerAddress).toBe("alice");
    expect(cache.size()).toBe(1);
  }
});

test("non-string payer addresses and schemes cannot overwrite a live entry", () => {
  const cache = new PaymentAuthCache(60000, 1);
  cache.set("live", "alice");
  for (const value of invalidValues) {
    expect(() => cache.set("live", value as never, "exact")).toThrow(
      "Invalid auth cache entry",
    );
    expect(cache.get("live")).toMatchObject({
      payerAddress: "alice",
      scheme: "x402",
    });
    expect(cache.size()).toBe(1);
  }
  for (const value of invalidValues.filter((item) => item !== undefined)) {
    expect(() => cache.set("live", "bob", value as never)).toThrow(
      "Invalid auth cache entry",
    );
    expect(cache.get("live")?.payerAddress).toBe("alice");
    expect(cache.size()).toBe(1);
  }
});

test("invalid lookups and writes do not observe the clock or expire live entries", () => {
  withClock((setNow) => {
    const cache = new PaymentAuthCache(100, 2);
    cache.set("live", "alice");

    setNow(1200);
    expect(cache.get({} as never)).toBeNull();
    setNow(1050);
    expect(cache.get("live")?.payerAddress).toBe("alice");

    setNow(1200);
    expect(() => cache.set(17 as never, "bob")).toThrow(
      "Invalid auth cache entry",
    );
    setNow(1050);
    expect(cache.get("live")?.payerAddress).toBe("alice");
    expect(cache.size()).toBe(1);
  });
});

test("primitive string keys including the empty key and default scheme remain valid", () => {
  const cache = new PaymentAuthCache(60000, 2);
  cache.set("", "alice");
  cache.set("other", "bob", "exact");
  expect(cache.get("")).toMatchObject({
    payerAddress: "alice",
    scheme: "x402",
  });
  expect(cache.get("other")).toMatchObject({
    payerAddress: "bob",
    scheme: "exact",
  });
});
