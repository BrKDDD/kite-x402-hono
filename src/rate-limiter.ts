import type { Context, MiddlewareHandler } from "hono";

export interface RateLimiterOptions {
  /** Maximum number of tokens available in the bucket (burst capacity). */
  capacity: number;
  /** Number of tokens refilled per second. */
  refillRatePerSec: number;
  /** Cleanup interval in milliseconds for purging stale client buckets. */
  cleanupIntervalMs?: number;
  /** Custom key extractor (defaults to client IP or 'unknown'). */
  keyExtractor?: (c: Context) => string;
}

export interface RateLimitStatus {
  allowed: boolean;
  remaining: number;
  limit: number;
  resetInSec: number;
}

interface Bucket {
  tokens: number;
  lastRefillMs: number;
  lastAccessMs: number;
}

/**
 * In-memory Token Bucket Rate Limiter with sub-second precision and sliding refill.
 */
export class AdaptiveRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  public readonly capacity: number;
  public readonly refillRatePerSec: number;
  private readonly cleanupIntervalMs: number;
  private lastCleanupMs: number | undefined;

  constructor(options: RateLimiterOptions) {
    // 每项只读取一次，校验和安装同一份值；无效字段保持原有短路顺序。
    const capacity = options.capacity;
    if (capacity <= 0 || !Number.isFinite(capacity)) {
      throw new Error("Rate limiter capacity must be a positive finite number");
    }
    if (capacity > Number.MAX_SAFE_INTEGER) {
      throw new Error(
        "Rate limiter capacity exceeds safe token accounting range",
      );
    }
    const refillRatePerSec = options.refillRatePerSec;
    if (refillRatePerSec <= 0 || !Number.isFinite(refillRatePerSec)) {
      throw new Error(
        "Rate limiter refillRatePerSec must be a positive finite number",
      );
    }
    const cleanupIntervalMs = options.cleanupIntervalMs ?? 300_000; // 5 min
    if (!Number.isFinite(cleanupIntervalMs) || cleanupIntervalMs <= 0) {
      throw new Error(
        "Rate limiter cleanupIntervalMs must be a positive finite number",
      );
    }
    this.capacity = capacity;
    this.refillRatePerSec = refillRatePerSec;
    this.cleanupIntervalMs = cleanupIntervalMs;
    this.lastCleanupMs = undefined;
  }

  /**
   * Attempts to consume tokens from the bucket for the specified client key.
   */
  public consume(
    key: string,
    tokensToConsume = 1,
    nowMs = Date.now(),
  ): RateLimitStatus {
    if (!Number.isFinite(tokensToConsume) || tokensToConsume <= 0)
      throw new Error("Invalid token count");
    if (!Number.isFinite(nowMs))
      throw new Error("Invalid rate limiter timestamp");
    // Map compares non-primitive keys by identity, so each new object would
    // receive a fresh quota. Empty strings remain valid client keys.
    if (typeof key !== "string") throw new Error("Invalid rate limiter key");
    this.maybeCleanup(nowMs);

    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= 10000)
        return {
          allowed: false,
          remaining: 0,
          limit: this.capacity,
          resetInSec: 1,
        };
      // A request larger than the entire bucket can never be admitted.
      // Do not retain a full bucket for this new client: distinct clients
      // making impossible requests would otherwise exhaust capacity.
      if (tokensToConsume > this.capacity) {
        const resetInSec = Math.ceil(
          (tokensToConsume - this.capacity) / this.refillRatePerSec,
        );
        return {
          allowed: false,
          remaining: 0,
          limit: this.capacity,
          resetInSec: Math.max(1, resetInSec),
        };
      }
      bucket = {
        tokens: this.capacity,
        lastRefillMs: nowMs,
        lastAccessMs: nowMs,
      };
      this.buckets.set(key, bucket);
    } else {
      // Keep the refill baseline at the last successful debit. Storing a new
      // balance on every denied retry accumulates floating-point error, so a
      // client that retries can be refused after a quiet client is admitted.
      // lastAccessMs is the monotonic observation time, so a clock rollback
      // cannot rewind refill progress.
      bucket.lastAccessMs = Math.max(bucket.lastAccessMs, nowMs);
    }

    const available =
      bucket.lastAccessMs > bucket.lastRefillMs
        ? Math.min(
            this.capacity,
            bucket.tokens +
              ((bucket.lastAccessMs - bucket.lastRefillMs) / 1000) *
                this.refillRatePerSec,
          )
        : bucket.tokens;

    if (available >= tokensToConsume) {
      bucket.tokens = available - tokensToConsume;
      bucket.lastRefillMs = bucket.lastAccessMs;
      const resetInSec = Math.ceil(
        (this.capacity - bucket.tokens) / this.refillRatePerSec,
      );
      return {
        allowed: true,
        remaining: Math.floor(bucket.tokens),
        limit: this.capacity,
        resetInSec: Math.max(0, resetInSec),
      };
    }

    const deficit = tokensToConsume - available;
    const resetInSec = Math.ceil(deficit / this.refillRatePerSec);
    return {
      allowed: false,
      remaining: 0,
      limit: this.capacity,
      resetInSec: Math.max(1, resetInSec),
    };
  }

  /**
   * Resets rate limit for a specific key (useful in testing or administrative resets).
   */
  public reset(key: string): void {
    this.buckets.delete(key);
  }

  /**
   * Purges idle buckets only when their tokens have fully replenished.
   */
  private maybeCleanup(nowMs: number): void {
    if (this.lastCleanupMs === undefined) {
      this.lastCleanupMs = nowMs;
      return;
    }
    if (nowMs - this.lastCleanupMs < this.cleanupIntervalMs) return;
    this.lastCleanupMs = nowMs;
    const staleThreshold = nowMs - this.cleanupIntervalMs;
    for (const [key, bucket] of this.buckets.entries()) {
      const observedMs = Math.max(bucket.lastAccessMs, nowMs);
      const refilledTokens =
        bucket.tokens +
        (Math.max(0, observedMs - bucket.lastRefillMs) / 1000) *
          this.refillRatePerSec;
      // Recreating a partially refilled bucket would grant an unearned burst.
      if (
        bucket.lastAccessMs < staleThreshold &&
        refilledTokens >= this.capacity
      ) {
        this.buckets.delete(key);
      }
    }
  }

  /**
   * Total number of active rate-limited client keys.
   */
  public get activeClientCount(): number {
    return this.buckets.size;
  }
}

/**
 * Creates a Hono middleware handler for adaptive rate limiting.
 */
export function createRateLimiterMiddleware(
  options: RateLimiterOptions,
): MiddlewareHandler {
  const keyExtractorOption = options.keyExtractor;
  if (
    keyExtractorOption !== undefined &&
    typeof keyExtractorOption !== "function"
  ) {
    throw new Error("Rate limiter keyExtractor must be a function");
  }
  const limiter = new AdaptiveRateLimiter(options);
  const keyExtractor = keyExtractorOption ?? (() => "global");

  return async (c, next) => {
    c.header("cache-control", "no-store");
    const key = keyExtractor(c);
    const status = limiter.consume(key);

    c.header("X-RateLimit-Limit", status.limit.toString());
    c.header("X-RateLimit-Remaining", status.remaining.toString());
    c.header("X-RateLimit-Reset", status.resetInSec.toString());

    if (!status.allowed) {
      c.header("Retry-After", status.resetInSec.toString());
      return c.json(
        {
          error: "too_many_requests",
          message:
            "Rate limit exceeded. Please retry after the cooling window.",
          retryAfterSec: status.resetInSec,
        },
        429,
      );
    }

    await next();
    // Node 的 fetch/redirect 响应头只读，使用 Hono 保留正文与状态并复制头。
    c.header("Cache-Control", "no-store");
    c.header("X-RateLimit-Limit", status.limit.toString());
    c.header("X-RateLimit-Remaining", status.remaining.toString());
    c.header("X-RateLimit-Reset", status.resetInSec.toString());
  };
}

export interface TokenBucketOptions {
  rps: number;
  burst?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  resetSeconds: number;
  limit: number;
}

interface BucketState {
  tokens: number;
  lastDebit: number;
  lastSeen: number;
}

export class TokenBucketRateLimiter {
  private readonly rps: number;
  private readonly burst: number;
  private readonly buckets = new Map<string, BucketState>();
  private lastCleanup: number | undefined;

  constructor(options: TokenBucketOptions) {
    const rps = options.rps;
    if (!Number.isFinite(rps) || rps <= 0) {
      throw new Error("Rate limit RPS must be greater than zero");
    }
    const burst = options.burst;
    if (burst !== undefined && !Number.isFinite(burst))
      throw new Error("Rate limit burst must be finite");
    this.rps = rps;
    // 单次请求消耗一个 token；低速率的默认容量也必须能容纳一次请求。
    this.burst = burst && burst >= rps ? burst : Math.max(1, rps * 2);
    // 容量必须能逐枚扣减；非有限数或过大的浮点值会使配额无法耗尽。
    if (!Number.isFinite(this.burst) || this.burst > Number.MAX_SAFE_INTEGER)
      throw new Error("Rate limit burst exceeds safe token accounting range");
  }

  public getLimit(): number {
    return this.rps;
  }

  public getBurst(): number {
    return this.burst;
  }

  public consume(key: string, now: number = Date.now()): RateLimitDecision {
    if (!Number.isFinite(now))
      throw new Error("Invalid rate limiter timestamp");
    // Map compares non-primitive keys by identity, so each new object would
    // receive a fresh quota. Empty strings remain valid client keys.
    if (typeof key !== "string") throw new Error("Invalid rate limiter key");
    this.cleanup(now);
    let state = this.buckets.get(key);
    if (!state) {
      if (this.buckets.size >= 10000)
        return {
          allowed: false,
          remaining: 0,
          resetSeconds: 1,
          limit: this.rps,
        };
      state = {
        tokens: this.burst,
        lastDebit: now,
        lastSeen: now,
      };
      this.buckets.set(key, state);
    }

    // Preserve progress across clock rollback. Only successful debits move the
    // refill baseline, so denied retries cannot accumulate rounding errors.
    state.lastSeen = Math.max(state.lastSeen, now);
    const available = this.availableTokens(state, state.lastSeen);
    if (available >= 1) {
      state.tokens = available - 1;
      state.lastDebit = state.lastSeen;
      const resetSeconds = Math.ceil((this.burst - state.tokens) / this.rps);
      return {
        allowed: true,
        remaining: Math.floor(state.tokens),
        resetSeconds: Math.max(1, resetSeconds),
        limit: this.rps,
      };
    }

    // Rate limited
    const needed = 1 - available;
    const retryAfter = Math.max(1, Math.ceil(needed / this.rps));
    return {
      allowed: false,
      remaining: 0,
      resetSeconds: retryAfter,
      limit: this.rps,
    };
  }

  private availableTokens(state: BucketState, now: number): number {
    const elapsedSec = (now - state.lastDebit) / 1000;
    return Math.min(this.burst, state.tokens + elapsedSec * this.rps);
  }

  private cleanup(now: number): void {
    // Sweep at most once per second, without a background timer or a scan on every request.
    if (this.lastCleanup === undefined) {
      this.lastCleanup = now;
      return;
    }
    if (now - this.lastCleanup < 1000) return;
    this.lastCleanup = now;
    for (const [key, state] of this.buckets) {
      // A full bucket can be recreated without granting any extra tokens.
      if (this.availableTokens(state, now) >= this.burst)
        this.buckets.delete(key);
    }
  }

  public reset(key?: string): void {
    if (key !== undefined) {
      this.buckets.delete(key);
    } else {
      this.buckets.clear();
    }
  }

  public size(): number {
    return this.buckets.size;
  }
}
