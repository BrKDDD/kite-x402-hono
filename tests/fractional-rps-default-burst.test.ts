import { expect, test } from "bun:test";
import { TokenBucketRateLimiter } from "../src/rate-limiter.js";

/**
 * Fractional default rates (e.g. 0.1 rps) must still yield a usable burst.
 * A burst below one request would make the limiter reject every call,
 * so the default resolves to at least 1 token while keeping the configured rate.
 */
test("every positive fractional default rate can admit at least one request", () => {
  for (const rps of [0.01, 0.1, 0.49, 0.5]) {
    const limiter = new TokenBucketRateLimiter({ rps });
    expect(limiter.getBurst()).toBe(1);
    expect(limiter.consume("agent", 0).allowed).toBe(true);
    expect(limiter.consume("agent", 0).allowed).toBe(false);
  }
});

/**
 * At 0.1 rps a single token takes 10s to replenish: 9s is still denied,
 * and 10s admits the next request.
 */
test("low-rate defaults replenish one request only after the correct interval", () => {
  const limiter = new TokenBucketRateLimiter({ rps: 0.1 });
  expect(limiter.consume("agent", 0).allowed).toBe(true);
  expect(limiter.consume("agent", 9000).allowed).toBe(false);
  expect(limiter.consume("agent", 10000).allowed).toBe(true);
});

/**
 * A finite burst smaller than the rate is also normalized up to 1 so the
 * limiter stays usable instead of silently denying all traffic.
 */
test("finite below-rps burst fallback also remains usable", () => {
  const limiter = new TokenBucketRateLimiter({ rps: 0.1, burst: 0.05 });
  expect(limiter.getBurst()).toBe(1);
  expect(limiter.consume("agent", 0).allowed).toBe(true);
});

/**
 * Explicit bursts of at least one request are respected as-is.
 */
test("explicit usable bursts retain their configured capacity", () => {
  const limiter = new TokenBucketRateLimiter({ rps: 0.1, burst: 2 });
  expect(limiter.getBurst()).toBe(2);
  expect(limiter.consume("a", 0).remaining).toBe(1);
  expect(limiter.consume("a", 0).remaining).toBe(0);
  expect(limiter.consume("a", 0).allowed).toBe(false);
});

/**
 * For ordinary rates (>= 1 rps) the default burst remains rps * 2 seconds.
 */
test("ordinary defaults keep the existing two-second burst", () => {
  for (const rps of [1, 2, 100]) {
    const limiter = new TokenBucketRateLimiter({ rps });
    expect(limiter.getBurst()).toBe(rps * 2);
    expect(limiter.getLimit()).toBe(rps);
  }
});
