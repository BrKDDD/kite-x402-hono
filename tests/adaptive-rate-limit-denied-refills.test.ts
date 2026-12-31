import { expect, test } from "bun:test";
import { AdaptiveRateLimiter } from "../src/rate-limiter.js";

/**
 * Regression tests for `AdaptiveRateLimiter` refill accounting when a client
 * repeatedly retries a request that is denied for insufficient tokens.
 *
 * A denied `consume` call must not advance the bucket's refill baseline: the
 * client should gain tokens at exactly the configured refill rate regardless of
 * how many denied retries it made in between. These tests cover floating-point
 * drift, multi-token costs, backward clock steps, and idle-bucket cleanup.
 */

// Ten increments of 0.1 cannot be represented exactly, so storing the balance
// after every denied retry can leave a client just short of its next token.
test.each([
  { capacity: 1, refillRatePerSec: 1, stepMs: 100 },
  { capacity: 2, refillRatePerSec: 1, stepMs: 100 },
  { capacity: 1, refillRatePerSec: 0.1, stepMs: 1000 },
])(
  "denied retries do not delay the next adaptive token at %j",
  ({ capacity, refillRatePerSec, stepMs }) => {
    const limiter = new AdaptiveRateLimiter({ capacity, refillRatePerSec });
    for (const key of ["quiet", "busy"]) {
      expect(limiter.consume(key, capacity, 0).allowed).toBe(true);
    }
    for (let i = 1; i < 10; i++)
      expect(limiter.consume("busy", 1, i * stepMs).allowed).toBe(false);
    const due = 10 * stepMs;
    const quiet = limiter.consume("quiet", 1, due);
    expect(quiet.allowed).toBe(true);
    expect(limiter.consume("busy", 1, due)).toEqual(quiet);
    expect(limiter.consume("busy", 1, due).allowed).toBe(false);
  },
);

// A denied retry that requests more tokens than the bucket can ever hold must
// not reset the refill baseline for a later, smaller request.
test("denied retries of a multi-token cost do not delay a later smaller cost", () => {
  const limiter = new AdaptiveRateLimiter({
    capacity: 3,
    refillRatePerSec: 1,
  });
  expect(limiter.consume("quiet", 3, 0).allowed).toBe(true);
  expect(limiter.consume("busy", 3, 0).allowed).toBe(true);
  // Each denied retry asks for more than the bucket can ever hold refilled
  // within the retry interval, so it must not move the refill baseline.
  for (let i = 1; i < 10; i++)
    expect(limiter.consume("busy", 2, i * 100).allowed).toBe(false);
  const quiet = limiter.consume("quiet", 1, 1000);
  expect(quiet.allowed).toBe(true);
  expect(limiter.consume("busy", 1, 1000)).toEqual(quiet);
});

// Backward clock steps during denied retries must not rewind refill progress
// or restore tokens that were already spent.
test("clock rollback during denied retries does not restore spent adaptive tokens", () => {
  const limiter = new AdaptiveRateLimiter({
    capacity: 1,
    refillRatePerSec: 1,
  });
  expect(limiter.consume("agent", 1, 0).allowed).toBe(true);
  expect(limiter.consume("agent", 1, 900).allowed).toBe(false);
  // A backward step must not rewind the observed refill progress.
  expect(limiter.consume("agent", 1, 100).allowed).toBe(false);
  expect(limiter.consume("agent", 1, 900).allowed).toBe(false);
  expect(limiter.consume("agent", 1, 1000).allowed).toBe(true);
});

// Denied retries update the bucket's last-seen timestamp; cleanup must still
// reclaim the bucket once it is fully refilled and idle past the interval.
test("cleanup still reclaims a bucket that denied retries kept observing", () => {
  const limiter = new AdaptiveRateLimiter({
    capacity: 1,
    refillRatePerSec: 1,
    cleanupIntervalMs: 1000,
  });
  expect(limiter.consume("busy", 1, 0).allowed).toBe(true);
  for (let i = 1; i < 10; i++)
    expect(limiter.consume("busy", 1, i * 100).allowed).toBe(false);
  expect(limiter.consume("busy", 1, 1000).allowed).toBe(true);
  expect(limiter.activeClientCount).toBe(1);
  // Fully refilled and idle past the cleanup interval: safe to forget.
  limiter.consume("other", 1, 3000);
  expect(limiter.activeClientCount).toBe(1);
});
