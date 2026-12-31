import { expect, test } from "bun:test";
import { EdgeRateThrottler } from "../src/middleware/edge-rate-throttler.js";

test("non-Error backend failures release the reservation without exposing the rejection value", async () => {
  let attempts = 0;
  const limiter = new EdgeRateThrottler(
    {
      get: async () => null,
      increment: async () => {
        if (++attempts === 1) throw "private backend detail";
        return 1;
      },
    },
    1,
    60,
    () => 60_000,
    1,
  );
  await expect(limiter.isAllowed("first")).rejects.toThrow(
    /^Backend increment failed$/,
  );
  expect(await limiter.isAllowed("second")).toEqual({
    allowed: true,
    remaining: 0,
  });
  expect(attempts).toBe(2);
});

/**
 * Verifies that backend failures and malformed counter responses do not
 * consume client capacity in the throttler.
 *
 * The mock backend starts by throwing a connection error, then returns a
 * non-numeric counter (NaN), and finally behaves normally. The throttler
 * should propagate the first two errors without tracking the failed clients,
 * leaving full capacity available for subsequent requests.
 */
test("transient backend errors and malformed counters do not exhaust client capacity", async () => {
  let mode: "throw" | "nan" | "ok" = "throw";
  const counts = new Map<string, number>();
  const limiter = new EdgeRateThrottler(
    {
      get: async (key) => counts.get(key) ?? null,
      increment: async (key) => {
        if (mode === "throw") throw new Error("ECONNREFUSED");
        if (mode === "nan") return Number.NaN;
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return next;
      },
    },
    2,
    60,
    () => 1_700_000_000_000,
    2,
  );

  await expect(limiter.isAllowed("a")).rejects.toThrow("ECONNREFUSED");
  mode = "nan";
  await expect(limiter.isAllowed("b")).rejects.toThrow("positive counter");

  mode = "ok";
  expect(await limiter.isAllowed("c")).toEqual({ allowed: true, remaining: 1 });
  expect(await limiter.isAllowed("d")).toEqual({ allowed: true, remaining: 1 });
  expect(await limiter.isAllowed("e")).toEqual({
    allowed: false,
    remaining: 0,
  });
});

/**
 * Verifies that concurrent requests for new clients are still counted against
 * maxTrackedClients while their initial reservations are in flight.
 *
 * Two requests ("a" and "b") block inside the backend increment call. A third
 * request ("c") arrives while both reservations are pending and must be
 * rejected because the tracked-client limit of 2 is already reached. Once the
 * pending increments resolve, both in-flight requests are allowed.
 */
test("in-flight new client reservations still enforce maxTrackedClients concurrently", async () => {
  let releaseA!: () => void;
  let releaseB!: () => void;
  const counts = new Map<string, number>();
  const limiter = new EdgeRateThrottler(
    {
      get: async (key) => counts.get(key) ?? null,
      increment: async (key) => {
        if (key.endsWith(":a"))
          await new Promise<void>((r) => {
            releaseA = r;
          });
        if (key.endsWith(":b"))
          await new Promise<void>((r) => {
            releaseB = r;
          });
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return next;
      },
    },
    1,
    60,
    () => 1_700_000_000_000,
    2,
  );

  const pA = limiter.isAllowed("a");
  const pB = limiter.isAllowed("b");
  expect(await limiter.isAllowed("c")).toEqual({
    allowed: false,
    remaining: 0,
  });

  releaseA();
  releaseB();
  expect((await pA).allowed).toBe(true);
  expect((await pB).allowed).toBe(true);
});
