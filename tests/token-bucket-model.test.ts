import { expect, test } from "bun:test";
import {
  AdaptiveRateLimiter,
  TokenBucketRateLimiter,
} from "../src/rate-limiter.js";

const steps = 1024;
const keys = ["", "alice", "bob", "carol", "delta", "constructor", "__proto__"];

// 用虚拟偿还截止时间建模，不复制产品中的tokens/refill或清理算法，也不读私有状态。
class DebtClockModel {
  private paidUntil = new Map<string, number>();
  constructor(
    private readonly capacity: number,
    private readonly rate: number,
  ) {}

  consume(key: string, cost: number, now: number) {
    const interval = 1000 / this.rate;
    const debt = Math.max(now, this.paidUntil.get(key) ?? now);
    const next = debt + cost * interval;
    const excess = next - (now + this.capacity * interval);
    if (excess > 0) {
      return {
        allowed: false,
        remaining: 0,
        reset: Math.max(1, Math.ceil(excess / 1000)),
      };
    }
    this.paidUntil.set(key, next);
    return {
      allowed: true,
      remaining: Math.floor((now + this.capacity * interval - next) / interval),
      reset: Math.ceil((next - now) / 1000),
    };
  }
  reset(key?: string): void {
    if (key === undefined) this.paidUntil.clear();
    else this.paidUntil.delete(key);
  }
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
}

function tokenTrace(seed: number): void {
  for (const [rate, capacity] of [
    [0.5, 1],
    [2, 4],
    [8, 8],
  ] as const) {
    const limiter = new TokenBucketRateLimiter({ rps: rate, burst: capacity });
    const model = new DebtClockModel(capacity, rate);
    const next = random(seed);
    let now = 1_000_000;
    for (let step = 0; step < steps; step++) {
      now += [0, 125, 250, 500, 2000][next() % 5]!;
      const key = keys[next() % keys.length]!;
      const action = next() % 16;
      if (action === 0) {
        limiter.reset(key);
        model.reset(key);
      } else if (action === 1) {
        limiter.reset();
        model.reset();
      } else {
        const expected = model.consume(key, 1, now);
        const actual = limiter.consume(key, now);
        expect(
          actual,
          `token seed=${seed} rate=${rate} step=${step} key=${key}`,
        ).toEqual({
          allowed: expected.allowed,
          remaining: expected.remaining,
          resetSeconds: Math.max(1, expected.reset),
          limit: rate,
        });
      }
    }
  }
}

function adaptiveTrace(seed: number): void {
  for (const [rate, capacity] of [
    [0.5, 0.5],
    [2, 3],
    [8, 8],
  ] as const) {
    const limiter = new AdaptiveRateLimiter({
      capacity,
      refillRatePerSec: rate,
      cleanupIntervalMs: 500,
    });
    const model = new DebtClockModel(capacity, rate);
    const next = random(seed);
    let now = 1_000_000;
    for (let step = 0; step < steps; step++) {
      now += [0, 125, 250, 500, 2000][next() % 5]!;
      const key = keys[next() % keys.length]!;
      if (next() % 16 === 0) {
        limiter.reset(key);
        model.reset(key);
      } else {
        const cost = [0.25, 0.5, 1, 2, capacity + 0.25][next() % 5]!;
        const expected = model.consume(key, cost, now);
        const actual = limiter.consume(key, cost, now);
        expect(
          actual,
          `adaptive seed=${seed} rate=${rate} step=${step} key=${key}`,
        ).toEqual({
          allowed: expected.allowed,
          remaining: expected.remaining,
          resetInSec: expected.reset,
          limit: capacity,
        });
      }
    }
  }
}

// 固定种子保留可复现的长序列；18条轨迹各1024动作，共18432动作，不是18432项测试。
test("token_debt_model_seed_17", () => tokenTrace(17));
test("token_debt_model_seed_439041101", () => tokenTrace(439041101));
test("token_debt_model_seed_3735928559", () => tokenTrace(3735928559));
test("adaptive_debt_model_seed_17", () => adaptiveTrace(17));
test("adaptive_debt_model_seed_439041101", () => adaptiveTrace(439041101));
test("adaptive_debt_model_seed_3735928559", () => adaptiveTrace(3735928559));

// 边界键与特殊成本不应破坏限流器的状态隔离或计数语义。
test("token_bucket_boundary_keys_and_costs", () => {
  const limiter = new TokenBucketRateLimiter({ rps: 1, burst: 2 });
  const now = 2_000_000;
  const boundaryKeys = ["", "constructor", "__proto__", "a".repeat(4096)];

  for (const key of boundaryKeys) {
    expect(limiter.consume(key, now)).toEqual({
      allowed: true,
      remaining: 1,
      resetSeconds: 1,
      limit: 1,
    });
    expect(limiter.consume(key, now)).toEqual({
      allowed: true,
      remaining: 0,
      resetSeconds: 2,
      limit: 1,
    });
    expect(limiter.consume(key, now)).toEqual({
      allowed: false,
      remaining: 0,
      resetSeconds: 1,
      limit: 1,
    });
  }

  limiter.reset("constructor");
  expect(limiter.consume("constructor", now)).toEqual({
    allowed: true,
    remaining: 1,
    resetSeconds: 1,
    limit: 1,
  });
});

test("adaptive_boundary_keys_and_costs", () => {
  const limiter = new AdaptiveRateLimiter({
    capacity: 2,
    refillRatePerSec: 1,
    cleanupIntervalMs: 500,
  });
  const now = 3_000_000;
  const boundaryKeys = ["", "constructor", "__proto__", "a".repeat(4096)];

  for (const key of boundaryKeys) {
    expect(limiter.consume(key, 0, now)).toEqual({
      allowed: true,
      remaining: 2,
      resetInSec: 0,
      limit: 2,
    });
    expect(limiter.consume(key, 2, now)).toEqual({
      allowed: true,
      remaining: 0,
      resetInSec: 2,
      limit: 2,
    });
    expect(limiter.consume(key, 2.25, now)).toEqual({
      allowed: false,
      remaining: 0,
      resetInSec: 1,
      limit: 2,
    });
  }

  limiter.reset("__proto__");
  expect(limiter.consume("__proto__", 1, now)).toEqual({
    allowed: true,
    remaining: 1,
    resetInSec: 1,
    limit: 2,
  });
});

test("invalid_costs_are_rejected_without_mutating_state", () => {
  const tokenLimiter = new TokenBucketRateLimiter({ rps: 1, burst: 1 });
  const adaptiveLimiter = new AdaptiveRateLimiter({
    capacity: 1,
    refillRatePerSec: 1,
    cleanupIntervalMs: 500,
  });
  const now = 4_000_000;

  for (const cost of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => adaptiveLimiter.consume("alice", cost, now)).toThrow();
  }

  expect(adaptiveLimiter.consume("alice", 1, now)).toEqual({
    allowed: true,
    remaining: 0,
    resetInSec: 1,
    limit: 1,
  });
  expect(tokenLimiter.consume("alice", now)).toEqual({
    allowed: true,
    remaining: 0,
    resetSeconds: 1,
    limit: 1,
  });
});
