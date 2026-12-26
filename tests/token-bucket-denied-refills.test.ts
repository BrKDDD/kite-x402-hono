import { expect, test } from "bun:test";
import { TokenBucketRateLimiter } from "../src/rate-limiter.js";

test.each([
  { rps: 1, burst: 1, stepMs: 100 },
  { rps: 1, burst: 2, stepMs: 100 },
  { rps: 0.1, burst: 1, stepMs: 1000 },
])(
  "denied retries do not delay the next token at %j",
  ({ rps, burst, stepMs }) => {
    const limiter = new TokenBucketRateLimiter({ rps, burst });
    for (const key of ["quiet", "busy"]) {
      for (let i = 0; i < burst; i++)
        expect(limiter.consume(key, 0).allowed).toBe(true);
    }
    // Ten increments of 0.1 can round below one. Only one key retries.
    for (let i = 1; i < 10; i++)
      expect(limiter.consume("busy", i * stepMs).allowed).toBe(false);
    const due = 10 * stepMs;
    const quiet = limiter.consume("quiet", due);
    expect(quiet.allowed).toBe(true);
    expect(limiter.consume("busy", due)).toEqual(quiet);
    expect(limiter.consume("busy", due).allowed).toBe(false);
  },
);

test("a denied retry retains progress across rollback without earning a token early", () => {
  const limiter = new TokenBucketRateLimiter({ rps: 0.25, burst: 1 });
  expect(limiter.consume("agent", 0).allowed).toBe(true);
  expect(limiter.consume("agent", 3000).resetSeconds).toBe(1);
  expect(limiter.consume("agent", 1000).resetSeconds).toBe(1);
  expect(limiter.consume("agent", 3999).allowed).toBe(false);
  expect(limiter.consume("agent", 4000).allowed).toBe(true);
  expect(limiter.consume("agent", 4000).allowed).toBe(false);
});
