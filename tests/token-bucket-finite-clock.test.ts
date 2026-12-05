import { expect, test } from "bun:test";
import { TokenBucketRateLimiter } from "../src/rate-limiter.js";

for (const invalid of [NaN, Infinity, -Infinity]) {
  test(`rejects non-finite clock ${invalid} without poisoning new or existing buckets`, () => {
    const limiter = new TokenBucketRateLimiter({ rps: 1, burst: 2 });

    expect(() => limiter.consume("client-a", invalid)).toThrow(/timestamp/i);
    expect(limiter.size()).toBe(0);

    const first = limiter.consume("client-a", 1_000);
    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(1);

    expect(() => limiter.consume("client-a", invalid)).toThrow(/timestamp/i);

    // Bucket refill state and cleanup cadence must remain intact after rejected clock.
    const second = limiter.consume("client-a", 1_000);
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(0);

    const denied = limiter.consume("client-a", 1_000);
    expect(denied.allowed).toBe(false);

    const refilled = limiter.consume("client-a", 2_000);
    expect(refilled.allowed).toBe(true);
    expect(refilled.remaining).toBe(0);
  });
}
