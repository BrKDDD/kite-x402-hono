import { expect, test } from "bun:test";
import { EdgeRateThrottler, type RateLimitBackend } from "../src/index.js";

function atomicBackend(heldCalls: number[]) {
  const counts = new Map<string, number>();
  const calls: { key: string; ttl: number }[] = [];
  const waiting = new Map<
    number,
    {
      resolve: (count: number) => void;
      reject: (error: Error) => void;
      count: number;
    }
  >();
  const backend: RateLimitBackend = {
    get: async (key) => counts.get(key) ?? null,
    increment: async (key, ttl) => {
      const index = calls.push({ key, ttl });
      // 后端计数在响应前已原子更新；延迟只模拟网络返回，不制造非原子计数器。
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (!heldCalls.includes(index)) return count;
      return new Promise<number>((resolve, reject) => {
        waiting.set(index, { resolve, reject, count });
      });
    },
  };
  return {
    backend,
    calls,
    finish(index: number, outcome: "ok" | "reject" | "invalid" = "ok") {
      const pending = waiting.get(index);
      if (!pending) throw new Error("Missing deferred backend response");
      waiting.delete(index);
      if (outcome === "reject")
        pending.reject(new Error("fixture backend unavailable"));
      else pending.resolve(outcome === "invalid" ? Number.NaN : pending.count);
    },
  };
}

test("pending edge window rejects rollback before the first counter response", async () => {
  let now = 60_000;
  const source = atomicBackend([1]);
  const limiter = new EdgeRateThrottler(source.backend, 1, 60, () => now);
  const first = limiter.isAllowed("client");
  now = 0;
  let second;
  try {
    second = await limiter.isAllowed("client");
  } finally {
    source.finish(1);
  }
  expect(await first).toEqual({ allowed: true, remaining: 0 });
  expect(second).toEqual({ allowed: false, remaining: 0 });
  expect(source.calls).toEqual([
    { key: "ratelimit:60:1:client", ttl: 60 },
    { key: "ratelimit:60:1:client", ttl: 60 },
  ]);
});

test("pending edge window protects a tracked client during an unresolved advance", async () => {
  let now = 0;
  const source = atomicBackend([2]);
  const limiter = new EdgeRateThrottler(source.backend, 1, 60, () => now);
  expect((await limiter.isAllowed("client")).allowed).toBe(true);
  now = 60_000;
  const advanced = limiter.isAllowed("client");
  now = 0;
  let rolledBack;
  try {
    rolledBack = await limiter.isAllowed("client");
  } finally {
    source.finish(2);
  }
  expect((await advanced).allowed).toBe(true);
  expect(rolledBack).toEqual({ allowed: false, remaining: 0 });
  expect(source.calls.map((call) => call.key)).toEqual([
    "ratelimit:60:0:client",
    "ratelimit:60:1:client",
    "ratelimit:60:1:client",
  ]);
});

test("pending edge windows retain the greatest overlap across out of order responses", async () => {
  let now = 60_000;
  const source = atomicBackend([1, 2]);
  const limiter = new EdgeRateThrottler(source.backend, 1, 60, () => now);
  const first = limiter.isAllowed("client");
  now = 120_000;
  const second = limiter.isAllowed("client");
  now = 0;
  let rolledBack;
  try {
    rolledBack = await limiter.isAllowed("client");
  } finally {
    // 较新窗口先返回，旧响应不能把成功高水位写回较早窗口。
    source.finish(2);
    await second;
    source.finish(1);
  }
  expect((await first).allowed).toBe(true);
  expect(rolledBack).toEqual({ allowed: false, remaining: 0 });
  expect((await limiter.isAllowed("client")).allowed).toBe(false);
  expect(source.calls.map((call) => call.key)).toEqual([
    "ratelimit:60:1:client",
    "ratelimit:60:2:client",
    "ratelimit:60:2:client",
    "ratelimit:60:2:client",
  ]);
});

test("pending edge windows keep unrelated clients and capacity isolated", async () => {
  let now = 60_000;
  const source = atomicBackend([1]);
  const limiter = new EdgeRateThrottler(source.backend, 1, 60, () => now, 2);
  const first = limiter.isAllowed("a");
  now = 0;
  try {
    expect((await limiter.isAllowed("b")).allowed).toBe(true);
    expect((await limiter.isAllowed("b")).allowed).toBe(false);
    expect(await limiter.isAllowed("c")).toEqual({
      allowed: false,
      remaining: 0,
    });
  } finally {
    source.finish(1);
  }
  expect((await first).allowed).toBe(true);
  expect(source.calls.map((call) => call.key)).toEqual([
    "ratelimit:60:1:a",
    "ratelimit:60:0:b",
    "ratelimit:60:0:b",
  ]);
});

test("pending edge reservations release window and capacity after backend rejection", async () => {
  let now = 60_000;
  const source = atomicBackend([1]);
  const limiter = new EdgeRateThrottler(source.backend, 1, 60, () => now, 1);
  const first = limiter.isAllowed("client");
  const caught = first.catch((error) => error.message);
  expect((await limiter.isAllowed("other")).allowed).toBe(false);
  source.finish(1, "reject");
  expect(await caught).toBe("fixture backend unavailable");
  now = 0;
  expect((await limiter.isAllowed("client")).allowed).toBe(true);
  expect((await limiter.isAllowed("other")).allowed).toBe(false);
  expect(source.calls.map((call) => call.key)).toEqual([
    "ratelimit:60:1:client",
    "ratelimit:60:0:client",
  ]);
});

test("pending edge reservations release invalid counters without losing later quotas", async () => {
  let now = 60_000;
  const source = atomicBackend([1]);
  const limiter = new EdgeRateThrottler(source.backend, 1, 60, () => now, 1);
  const first = limiter.isAllowed("client");
  const caught = first.catch((error) => error.message);
  source.finish(1, "invalid");
  expect(await caught).toBe(
    "Backend must atomically return a positive counter",
  );
  now = 0;
  expect((await limiter.isAllowed("client")).allowed).toBe(true);
  now = 60_000;
  expect((await limiter.isAllowed("client")).allowed).toBe(false);
  expect(source.calls.map((call) => call.key)).toEqual([
    "ratelimit:60:1:client",
    "ratelimit:60:0:client",
    "ratelimit:60:1:client",
  ]);
});

test("pending edge window rejects re-entry after rollback even when backend resolves ok", async () => {
  let now = 60_000;
  const source = atomicBackend([1]);
  const limiter = new EdgeRateThrottler(source.backend, 1, 60, () => now, 1);
  const first = limiter.isAllowed("client");
  now = 0;
  const blocked = limiter.isAllowed("client");
  source.finish(1);
  expect(await first).toEqual({ allowed: true, remaining: 0 });
  expect(await blocked).toEqual({ allowed: false, remaining: 0 });
  expect(source.calls.map((call) => call.key)).toEqual([
    "ratelimit:60:1:client",
    "ratelimit:60:1:client",
  ]);
});
