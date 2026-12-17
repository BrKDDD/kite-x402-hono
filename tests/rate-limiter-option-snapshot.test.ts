import { expect, test } from "bun:test";
import { Hono } from "hono";
import {
  AdaptiveRateLimiter,
  TokenBucketRateLimiter,
  createRateLimiterMiddleware,
  type RateLimiterOptions,
} from "../src/rate-limiter.js";
import { adaptiveRateLimiter } from "../src/middleware/adaptiveRateLimiter.js";
import type { AdaptiveRateLimiterOptions } from "../src/middleware/adaptiveRateLimiter.js";

test("AdaptiveRateLimiter validates and installs the first observed options", () => {
  let capacityReads = 0;
  let refillReads = 0;
  const limiter = new AdaptiveRateLimiter({
    get capacity() {
      return ++capacityReads === 1 ? 2 : -5;
    },
    get refillRatePerSec() {
      return ++refillReads === 1 ? 1 : 0;
    },
  });

  expect(capacityReads).toBe(1);
  expect(refillReads).toBe(1);
  expect(limiter.capacity).toBe(2);
  expect(limiter.refillRatePerSec).toBe(1);
  expect(limiter.consume("client", 1, 0)).toMatchObject({
    allowed: true,
    remaining: 1,
    limit: 2,
  });
});

test("AdaptiveRateLimiter does not consult later options after an invalid earlier one", () => {
  let capacityReads = 0;
  let refillReads = 0;
  expect(
    () =>
      new AdaptiveRateLimiter({
        get capacity() {
          capacityReads++;
          return Number.NaN;
        },
        get refillRatePerSec() {
          refillReads++;
          return 1;
        },
      }),
  ).toThrow("Rate limiter capacity must be a positive finite number");
  expect(capacityReads).toBe(1);
  expect(refillReads).toBe(0);
});

test("TokenBucketRateLimiter snapshots rate and burst getters once", () => {
  let rpsReads = 0;
  let burstReads = 0;
  const limiter = new TokenBucketRateLimiter({
    get rps() {
      return ++rpsReads <= 2 ? 5 : -1;
    },
    get burst() {
      return ++burstReads === 1 ? 7 : 0;
    },
  });

  expect(rpsReads).toBe(1);
  expect(burstReads).toBe(1);
  expect(limiter.getLimit()).toBe(5);
  expect(limiter.getBurst()).toBe(7);
  expect(limiter.consume("client", 1000)).toMatchObject({
    allowed: true,
    limit: 5,
    remaining: 6,
  });
});

test("TokenBucketRateLimiter rejects a non-finite first rate without later reads", () => {
  let rpsReads = 0;
  let burstReads = 0;
  expect(
    () =>
      new TokenBucketRateLimiter({
        get rps() {
          rpsReads++;
          return Number.POSITIVE_INFINITY;
        },
        get burst() {
          burstReads++;
          return 1;
        },
      }),
  ).toThrow("Rate limit RPS must be greater than zero");
  expect(rpsReads).toBe(1);
  expect(burstReads).toBe(0);
});

test("createRateLimiterMiddleware installs the validated keyExtractor value once", async () => {
  let reads = 0;
  const options = {
    capacity: 2,
    refillRatePerSec: 1,
    get keyExtractor() {
      reads++;
      return reads === 1 ? () => "trusted-client" : "not-a-function";
    },
  } as unknown as RateLimiterOptions;
  const app = new Hono();
  app.use(createRateLimiterMiddleware(options));
  app.get("/", (c) => c.text("ok"));
  expect((await app.request("/")).status).toBe(200);
  expect(reads).toBe(1);
});

test("adaptiveRateLimiter installs the validated keyGenerator value once", async () => {
  let reads = 0;
  const app = new Hono();
  app.use(
    adaptiveRateLimiter({
      maxRequests: 1,
      get keyGenerator() {
        reads++;
        return reads === 1 ? () => "trusted-client" : "not-a-function";
      },
    } as unknown as AdaptiveRateLimiterOptions),
  );
  app.get("/", (c) => c.text("ok"));

  expect((await app.request("/")).status).toBe(200);
  expect((await app.request("/")).status).toBe(429);
  expect(reads).toBe(1);
});

test("an invalid first key generator still fails before installation", () => {
  let reads = 0;
  expect(() =>
    adaptiveRateLimiter({
      get keyGenerator() {
        reads++;
        return reads === 1 ? "not-a-function" : () => "trusted-client";
      },
    } as unknown as AdaptiveRateLimiterOptions),
  ).toThrow("A trusted keyGenerator is required");
  expect(reads).toBe(1);
});
