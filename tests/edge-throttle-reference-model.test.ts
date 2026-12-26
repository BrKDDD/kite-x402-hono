import { describe, expect, test } from "bun:test";

import {
  EdgeRateThrottler,
  type RateLimitBackend,
} from "../src/middleware/edge-rate-throttler.js";

/**
 * Independent model of the edge throttler's concurrency and clock-rollback
 * contract. The production class coordinates three live maps and a deferred
 * backend; this model keeps the same state transitions as plain map/array
 * bookkeeping and never calls the production class to derive expectations.
 *
 * No production defect is claimed: this is coverage-driven contract pinning.
 */

interface Verdict {
  readonly allowed: boolean;
  readonly remaining: number;
}

type Begin =
  | { readonly kind: "capacity_denied" }
  | { readonly kind: "pending"; readonly key: string };

class ReferenceEdgeThrottler {
  private readonly highWater = new Map<string, number>();
  private readonly inFlightNew = new Map<string, number>();
  private readonly inFlightPeak = new Map<
    string,
    { peak: number; pending: number }
  >();
  private readonly counters = new Map<string, number>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowSeconds: number,
    private readonly maxTrackedClients: number,
  ) {}

  begin(clientId: string, now: number): Begin {
    const wall = Math.floor(now / (this.windowSeconds * 1000));
    const previous = this.highWater.get(clientId);
    let reservedNew = false;
    if (previous === undefined) {
      if (
        !this.inFlightNew.has(clientId) &&
        this.highWater.size + this.inFlightNew.size >= this.maxTrackedClients
      ) {
        return { kind: "capacity_denied" };
      }
      this.inFlightNew.set(clientId, (this.inFlightNew.get(clientId) ?? 0) + 1);
      reservedNew = true;
    }
    const active = this.inFlightPeak.get(clientId);
    const window = Math.max(wall, previous ?? wall, active?.peak ?? wall);
    this.inFlightPeak.set(clientId, {
      peak: window,
      pending: (active?.pending ?? 0) + 1,
    });
    return {
      kind: "pending",
      key: ["ratelimit", this.windowSeconds, window, clientId].join(":"),
    };
  }

  /** A valid backend counter commits the client and its high-water window. */
  resolve(clientId: string, key: string, count: number): Verdict {
    const window = Number(key.split(":")[2]);
    const latest = this.highWater.get(clientId);
    this.highWater.set(
      clientId,
      latest === undefined ? window : Math.max(latest, window),
    );
    this.inFlightNew.delete(clientId);
    this.releasePeak(clientId);
    const keyCount = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, keyCount);
    expect(count).toBe(keyCount);
    return {
      allowed: count <= this.maxRequests,
      remaining: Math.max(0, this.maxRequests - count),
    };
  }

  /** A failed or invalid backend response releases only this reservation. */
  reject(clientId: string): void {
    this.releasePeak(clientId);
    const pending = this.inFlightNew.get(clientId);
    if (pending !== undefined) {
      if (pending <= 1) this.inFlightNew.delete(clientId);
      else this.inFlightNew.set(clientId, pending - 1);
    }
  }

  private releasePeak(clientId: string): void {
    const active = this.inFlightPeak.get(clientId);
    if (!active) return;
    active.pending -= 1;
    if (active.pending === 0) this.inFlightPeak.delete(clientId);
  }
}

interface DeferredCall {
  readonly clientId: string;
  readonly key: string;
  readonly settle: (outcome: number | Error) => void;
  readonly promise: Promise<Verdict>;
}

class DifferentialHarness {
  private now = 0;
  private readonly pending: DeferredCall[] = [];
  private readonly lastIncrement: { key: string; ttl: number }[] = [];
  private readonly backend: RateLimitBackend;
  private readonly limiter: EdgeRateThrottler;
  private readonly model: ReferenceEdgeThrottler;
  private readonly windowSeconds: number;

  constructor(
    maxRequests: number,
    windowSeconds: number,
    maxTrackedClients: number,
    initialNow: number,
  ) {
    this.now = initialNow;
    this.windowSeconds = windowSeconds;
    this.backend = {
      get: async () => null,
      increment: (key, ttlSeconds) => {
        this.lastIncrement.push({ key, ttl: ttlSeconds });
        return new Promise<number>((resolve, reject) => {
          // isAllowed() invokes increment synchronously; start() pairs this
          // deferred with the in-flight call immediately afterwards.
          this.deferQueue.push({ key, resolve, reject });
        });
      },
    };
    this.limiter = new EdgeRateThrottler(
      this.backend,
      maxRequests,
      windowSeconds,
      () => this.now,
      maxTrackedClients,
    );
    this.model = new ReferenceEdgeThrottler(
      maxRequests,
      windowSeconds,
      maxTrackedClients,
    );
  }

  private readonly deferQueue: {
    readonly key: string;
    readonly resolve: (count: number) => void;
    readonly reject: (error: Error) => void;
  }[] = [];

  async start(clientId: string, now: number): Promise<void> {
    this.now = now;
    const begin = this.model.begin(clientId, now);
    const actual = this.limiter.isAllowed(clientId);
    if (begin.kind === "capacity_denied") {
      expect(this.deferQueue.length).toBe(0);
      expect(await actual).toEqual({ allowed: false, remaining: 0 });
      return;
    }
    const deferred = this.deferQueue.shift();
    if (!deferred) throw new Error("Backend increment was not called");
    expect(deferred.key).toBe(begin.key);
    expect(this.lastIncrement.at(-1)).toEqual({
      key: begin.key,
      ttl: this.windowSeconds,
    });
    this.pending.push({
      clientId,
      key: begin.key,
      settle: (outcome) => {
        if (outcome instanceof Error) deferred.reject(outcome);
        else deferred.resolve(outcome);
      },
      promise: actual,
    });
  }

  /** Settle one in-flight call by index; returns the observed outcome. */
  async settle(
    index: number,
    injected?: number | Error,
  ): Promise<Verdict | string> {
    const call = this.pending.splice(index, 1)[0];
    if (!call) throw new Error("Missing in-flight call");
    let outcome: number | Error;
    outcome = injected ?? this.backendValue(call.key);
    call.settle(outcome);
    let actual: Verdict | string;
    try {
      actual = await call.promise;
    } catch (error) {
      actual = error instanceof Error ? error.message : String(error);
    }
    if (outcome instanceof Error) {
      this.model.reject(call.clientId);
      expect(actual).toBe(outcome.message);
    } else if (!Number.isSafeInteger(outcome) || outcome < 1) {
      this.model.reject(call.clientId);
      expect(actual).toBe("Backend must atomically return a positive counter");
    } else {
      expect(actual).toEqual(
        this.model.resolve(call.clientId, call.key, outcome),
      );
    }
    return actual;
  }

  get inFlight(): number {
    return this.pending.length;
  }

  private readonly backendCounts = new Map<string, number>();

  private backendValue(key: string): number {
    const count = (this.backendCounts.get(key) ?? 0) + 1;
    this.backendCounts.set(key, count);
    return count;
  }
}

describe("EdgeRateThrottler independent reference model", () => {
  const ok: RateLimitBackend = {
    get: async () => null,
    increment: async () => 1,
  };

  test("rejects invalid limits, client identifiers and clocks", () => {
    expect(() => new EdgeRateThrottler(ok, 0, 60)).toThrow(
      "Invalid edge limits",
    );
    expect(() => new EdgeRateThrottler(ok, 1.5, 60)).toThrow(
      "Invalid edge limits",
    );
    expect(() => new EdgeRateThrottler(ok, 2, 0)).toThrow(
      "Invalid edge limits",
    );
    expect(() => new EdgeRateThrottler(ok, 2, 0.5)).toThrow(
      "Invalid edge limits",
    );
    expect(() => new EdgeRateThrottler(ok, 2, 60, null as never)).toThrow(
      "Invalid edge limits",
    );
    expect(() => new EdgeRateThrottler(ok, 2, 60, () => 0, 0)).toThrow(
      "Invalid edge limits",
    );
    expect(
      () => new EdgeRateThrottler(ok, 2, Number.MAX_SAFE_INTEGER, () => 0),
    ).toThrow("Invalid edge limits");

    const limiter = new EdgeRateThrottler(ok, 2, 60, () => 0);
    for (const client of [undefined, null, 17, {}, [], "", new String("a")]) {
      expect(() => limiter.isAllowed(client as never)).toThrow(
        "Invalid edge client identifier",
      );
    }
    for (const clock of [
      () => -1,
      () => Number.NaN,
      () => Infinity,
      () => 2 ** 53,
    ]) {
      const broken = new EdgeRateThrottler(ok, 2, 60, clock);
      expect(() => broken.isAllowed("client")).toThrow("Invalid edge clock");
    }
  });

  test("pins fixed-window key arithmetic and remaining counts", async () => {
    const h = new DifferentialHarness(2, 60, 4, 0);
    expect(await h.start("alice", 0)).toBeUndefined();
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 1 });
    expect(await h.start("alice", 59_999)).toBeUndefined();
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 0 });
    expect(await h.start("alice", 60_000)).toBeUndefined();
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 1 });
    expect(await h.start("alice", 119_999)).toBeUndefined();
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 0 });
    // A clock rollback selects the retained high-water window, not the past one.
    expect(await h.start("alice", 0)).toBeUndefined();
    expect(await h.settle(0)).toEqual({
      allowed: false,
      remaining: 0,
    });
  });

  test("overlapping calls never select a window earlier than the observed peak", async () => {
    const h = new DifferentialHarness(1, 60, 4, 0);
    await h.start("alice", 0);
    await h.start("alice", 120_000);
    expect(h.inFlight).toBe(2);
    // The first call already targeted window 0; the later one advances to 2.
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 0 });
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 0 });
    // Subsequent calls after the rollback also stay on the peak window.
    await h.start("alice", 0);
    expect(await h.settle(0)).toEqual({
      allowed: false,
      remaining: 0,
    });
  });

  test("releases failed reservations without committing a high-water mark", async () => {
    const h = new DifferentialHarness(1, 60, 1, 0);
    await h.start("alice", 60_000);
    // New client "bob" is denied because the only capacity slot is reserved.
    await h.start("bob", 60_000);
    expect(await h.settle(0, new Error("backend offline"))).toBe(
      "backend offline",
    );
    // Now bob can take the released slot; alice's failed call committed nothing.
    await h.start("bob", 60_000);
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 0 });
    await h.start("alice", 0);
    // A committed high-water mark survives rollback when capacity allows.
    const h2 = new DifferentialHarness(1, 60, 2, 0);
    await h2.start("alice", 60_000);
    expect(await h2.settle(0)).toEqual({ allowed: true, remaining: 0 });
    await h2.start("bob", 60_000);
    expect(await h2.settle(0)).toEqual({ allowed: true, remaining: 0 });
    await h2.start("alice", 0);
    expect(await h2.settle(0)).toEqual({ allowed: false, remaining: 0 });
  });

  test("rejects invalid backend counters without evicting an incumbent", async () => {
    const h = new DifferentialHarness(2, 60, 2, 0);
    await h.start("alice", 0);
    await h.start("bob", 0);
    await h.start("carol", 0);
    for (const bad of [
      0,
      -1,
      1.5,
      Number.NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      await h.start("alice", 0);
      expect(await h.settle(h.inFlight - 1, bad)).toBe(
        "Backend must atomically return a positive counter",
      );
    }
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 1 });
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 1 });
    await h.start("carol", 0);
    await h.start("alice", 0);
    expect(h.inFlight).toBe(1); // carol is still denied, no incumbent eviction
    expect(await h.settle(0)).toEqual({ allowed: true, remaining: 0 });
  });

  test("agrees with the model across deterministic interleaved histories", async () => {
    for (const seed of [0x2026_1225, 0x51a7_c0de, 0x1357_9bdf, 0xfeed_face]) {
      let state = seed;
      const next = (modulus: number): number => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        return state % modulus;
      };
      const maxRequests = 1 + next(3);
      const windowSeconds = 1 + next(4);
      const maxTrackedClients = 1 + next(4);
      const h = new DifferentialHarness(
        maxRequests,
        windowSeconds,
        maxTrackedClients,
        windowSeconds * 1000,
      );
      const clients = ["c0", "c1", "c2", "c3", "c4"].slice(0, 2 + next(4));
      let clock = windowSeconds * 1000;

      for (let step = 0; step < 200; step += 1) {
        const roll = next(10);
        if (roll < 5 || h.inFlight === 0) {
          // Clock may jump forward or roll back; rejected invalid clocks are
          // covered above, so only safe non-negative readings are generated.
          const delta = next(7) - 2;
          clock = Math.max(0, clock + delta * windowSeconds * 1000);
          await h.start(clients[next(clients.length)]!, clock);
        } else {
          const index = next(h.inFlight);
          if (next(8) === 0) {
            const bad = [0, -3, 1.25, Number.NaN][next(4)]!;
            await h.settle(index, bad);
          } else if (next(12) === 0) {
            await h.settle(index, new Error("fixture backend unavailable"));
          } else {
            await h.settle(index);
          }
        }
      }
      while (h.inFlight > 0) {
        await h.settle(0);
      }
    }
  });
});
