import { expect, test } from "bun:test";
import { EdgeRateThrottler } from "../src/middleware/edge-rate-throttler.js";

function memoryBackend() {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    backend: {
      get: async (key: string) => counts.get(key) ?? null,
      increment: async (key: string) => {
        keys.push(key);
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return next;
      },
    },
  };
}

test("non-string and empty client identifiers are rejected before clock or backend access", async () => {
  for (const invalid of [null, undefined, 0, 1, 1n, {}, [], "", true]) {
    let clockReads = 0;
    const source = memoryBackend();
    const limiter = new EdgeRateThrottler(
      source.backend,
      2,
      60,
      () => {
        clockReads++;
        return 1_700_000_000_000;
      },
      4,
    );

    await expect(
      limiter.isAllowed(invalid as unknown as string),
    ).rejects.toThrow("Invalid edge client identifier");
    expect(clockReads).toBe(0);
    expect(source.keys).toEqual([]);
  }
});

test("distinct invalid values cannot share a backend counter key with an empty client", async () => {
  const source = memoryBackend();
  const limiter = new EdgeRateThrottler(
    source.backend,
    2,
    60,
    () => 1_700_000_000_000,
  );

  // Before validation, null, undefined and "" all join to the same key
  // "ratelimit:60:<window>:" while being tracked as separate clients.
  await expect(limiter.isAllowed(null as unknown as string)).rejects.toThrow(
    "Invalid edge client identifier",
  );
  await expect(
    limiter.isAllowed(undefined as unknown as string),
  ).rejects.toThrow("Invalid edge client identifier");
  await expect(limiter.isAllowed("" as unknown as string)).rejects.toThrow(
    "Invalid edge client identifier",
  );
  expect(source.keys).toEqual([]);

  // A number and its string spelling also cannot share one quota.
  await expect(limiter.isAllowed(1 as unknown as string)).rejects.toThrow(
    "Invalid edge client identifier",
  );
  expect(await limiter.isAllowed("1")).toEqual({
    allowed: true,
    remaining: 1,
  });
  expect(source.keys).toEqual(["ratelimit:60:28333333:1"]);
});

test("normal primitive string identifiers remain independent and throttled", async () => {
  const source = memoryBackend();
  const limiter = new EdgeRateThrottler(
    source.backend,
    1,
    60,
    () => 1_700_000_000_000,
    10,
  );

  expect(await limiter.isAllowed("client-a")).toEqual({
    allowed: true,
    remaining: 0,
  });
  expect(await limiter.isAllowed("client-b")).toEqual({
    allowed: true,
    remaining: 0,
  });
  expect(await limiter.isAllowed("client-a")).toEqual({
    allowed: false,
    remaining: 0,
  });
  expect(source.keys).toHaveLength(3);
});

test("whitespace-only client identifiers are rejected before clock or backend access", async () => {
  for (const invalid of [" ", "   ", "\t", "\n"]) {
    let clockReads = 0;
    const source = memoryBackend();
    const limiter = new EdgeRateThrottler(
      source.backend,
      2,
      60,
      () => {
        clockReads++;
        return 1_700_000_000_000;
      },
      4,
    );

    await expect(limiter.isAllowed(invalid)).rejects.toThrow(
      "Invalid edge client identifier",
    );
    expect(clockReads).toBe(0);
    expect(source.keys).toEqual([]);
  }
});
