import { expect, test } from "bun:test";
import { AdaptiveRateLimiter } from "../src/rate-limiter.js";

test("denied oversized requests do not allocate new client buckets", () => {
  const limiter = new AdaptiveRateLimiter({ capacity: 2, refillRatePerSec: 1 });
  expect(limiter.consume("client", 3, 0)).toEqual({
    allowed: false,
    remaining: 0,
    limit: 2,
    resetInSec: 1,
  });
  expect(limiter.activeClientCount).toBe(0);
});

test("oversized requests from distinct clients leave capacity available", () => {
  const limiter = new AdaptiveRateLimiter({
    capacity: 2,
    refillRatePerSec: 0.5,
    cleanupIntervalMs: 600_000,
  });
  for (let i = 0; i < 10_000; i++) {
    expect(limiter.consume("client-" + i, 4, 0).allowed).toBe(false);
  }
  expect(limiter.activeClientCount).toBe(0);
  expect(limiter.consume("legitimate", 2, 1)).toEqual({
    allowed: true,
    remaining: 0,
    limit: 2,
    resetInSec: 4,
  });
});

test("default requests larger than a fractional capacity do not retain clients", () => {
  const limiter = new AdaptiveRateLimiter({
    capacity: 0.5,
    refillRatePerSec: 0.25,
  });
  expect(limiter.consume("", undefined, 0)).toEqual({
    allowed: false,
    remaining: 0,
    limit: 0.5,
    resetInSec: 2,
  });
  expect(limiter.activeClientCount).toBe(0);
  expect(limiter.consume("", 0.5, 0).allowed).toBe(true);
  expect(limiter.activeClientCount).toBe(1);
});

test("exact-capacity requests still consume a new client's tokens", () => {
  const limiter = new AdaptiveRateLimiter({ capacity: 2, refillRatePerSec: 1 });
  expect(limiter.consume("client", 2, 0)).toEqual({
    allowed: true,
    remaining: 0,
    limit: 2,
    resetInSec: 2,
  });
  expect(limiter.activeClientCount).toBe(1);
  expect(limiter.consume("client", 1, 0).allowed).toBe(false);
  expect(limiter.consume("client", 1, 1000).allowed).toBe(true);
});

test("oversized requests preserve an existing client's remaining tokens", () => {
  const limiter = new AdaptiveRateLimiter({ capacity: 3, refillRatePerSec: 1 });
  expect(limiter.consume("client", 1, 0).allowed).toBe(true);
  expect(limiter.consume("client", 5, 0)).toEqual({
    allowed: false,
    remaining: 0,
    limit: 3,
    resetInSec: 3,
  });
  expect(limiter.activeClientCount).toBe(1);
  expect(limiter.consume("client", 2, 0).allowed).toBe(true);
});

test("a full limiter still returns its capacity denial to new clients", () => {
  const limiter = new AdaptiveRateLimiter({ capacity: 2, refillRatePerSec: 1 });
  for (let i = 0; i < 10_000; i++) limiter.consume("client-" + i, 1, 0);
  expect(limiter.consume("new", 5, 0)).toEqual({
    allowed: false,
    remaining: 0,
    limit: 2,
    resetInSec: 1,
  });
  expect(limiter.activeClientCount).toBe(10_000);
});
