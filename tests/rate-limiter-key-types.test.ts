import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  AdaptiveRateLimiter,
  createRateLimiterMiddleware,
  TokenBucketRateLimiter,
} from "../src/rate-limiter.js";
import { SlidingWindowLimiter } from "../src/middleware/sliding-window-limiter.js";

const originalNow = Date.now;
afterEach(() => {
  Date.now = originalNow;
});

const limiters = [
  {
    name: "SlidingWindowLimiter",
    create() {
      const limiter = new SlidingWindowLimiter(60_000, 1, 3);
      return (key: unknown, now: number) => {
        Date.now = () => now;
        return limiter.check(key as string).allowed;
      };
    },
  },
  {
    name: "TokenBucketRateLimiter",
    create() {
      const limiter = new TokenBucketRateLimiter({ rps: 0.000001, burst: 1 });
      return (key: unknown, now: number) =>
        limiter.consume(key as string, now).allowed;
    },
  },
  {
    name: "AdaptiveRateLimiter",
    create() {
      const limiter = new AdaptiveRateLimiter({
        capacity: 1,
        refillRatePerSec: 0.000001,
      });
      return (key: unknown, now: number) =>
        limiter.consume(key as string, 1, now).allowed;
    },
  },
];

for (const definition of limiters) {
  describe(definition.name + " key types", () => {
    test("rejects non-string keys without creating client buckets", () => {
      const consume = definition.create();
      const invalid: unknown[] = [
        null,
        undefined,
        1,
        1n,
        true,
        Symbol("client"),
        ["client"],
        { id: "client" },
        new String("client"),
        () => "client",
      ];
      for (const key of invalid) {
        expect(() => consume(key, 1_000)).toThrow("Invalid rate limiter key");
      }
    });

    test("repeated object representations cannot bypass the client limit", () => {
      const consume = definition.create();
      for (let i = 0; i < 3; i++) {
        expect(() => consume({ toString: () => "client" }, 1_000)).toThrow(
          "Invalid rate limiter key",
        );
      }
      expect(consume("client", 1_000)).toBe(true);
      expect(consume("client", 1_000)).toBe(false);
      expect(() => consume({}, 120_000)).toThrow("Invalid rate limiter key");
      expect(consume("client", 1_001)).toBe(false);
    });

    test("preserves every string key, including empty and distinct strings", () => {
      const consume = definition.create();
      for (const key of ["", " ", "client"]) {
        expect(consume(key, 1_000)).toBe(true);
        expect(consume(key, 1_000)).toBe(false);
      }
    });
  });
}

test("rejected keys do not occupy token-bucket capacity or trigger cleanup", () => {
  const limiter = new TokenBucketRateLimiter({ rps: 1, burst: 1 });
  expect(() => limiter.consume(1 as unknown as string, 1_000)).toThrow(
    "Invalid rate limiter key",
  );
  expect(limiter.size()).toBe(0);
  limiter.consume("client", 1_000);
  expect(() => limiter.consume({} as unknown as string, 10_000)).toThrow(
    "Invalid rate limiter key",
  );
  expect(limiter.size()).toBe(1);

  const adaptive = new AdaptiveRateLimiter({
    capacity: 1,
    refillRatePerSec: 1,
    cleanupIntervalMs: 1_000,
  });
  adaptive.consume("client", 1, 1_000);
  expect(() => adaptive.consume(null as unknown as string, 1, 10_000)).toThrow(
    "Invalid rate limiter key",
  );
  expect(adaptive.activeClientCount).toBe(1);
});

test("middleware does not forward requests when its key extractor returns a non-string", async () => {
  let forwarded = 0;
  const app = new Hono();
  app.onError(() => new Response("error", { status: 500 }));
  app.use(
    createRateLimiterMiddleware({
      capacity: 1,
      refillRatePerSec: 1,
      keyExtractor: () => ({ id: "client" }) as unknown as string,
    }),
  );
  app.get("/", (c) => {
    forwarded++;
    return c.text("ok");
  });
  const response = await app.request("/");
  expect(response.status).toBe(500);
  expect(forwarded).toBe(0);
});
