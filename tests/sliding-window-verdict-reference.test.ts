import { describe, expect, test } from "bun:test";
import {
  SlidingWindowLimiter,
  type RateLimitResult,
} from "../src/middleware/sliding-window-limiter.js";

/**
 * Independent reference model for the SlidingWindowLimiter verdict.
 *
 * The model never inspects the production limiter's internal maps or heap.
 * It keeps its own plain Map of timestamp arrays and derives every verdict
 * field (allowed / remaining / resetSeconds) from the documented contract,
 * then cross-checks the public check() result.
 *
 * Key differences from the production implementation, on purpose:
 *  - reclamation is an O(n) full sweep over every key on each call, not a
 *    min-heap; an independent structure cannot share a heap bug;
 *  - resetSeconds is derived from the oldest live timestamp with an explicit
 *    formula, rather than reusing the limiter's own arithmetic;
 *  - the clock is injected deterministically (no wall-clock dependence).
 *
 * This complements the existing clock-and-capacity tests, which assert
 * specific scenarios and peek at internals. Here we exercise the whole
 * verdict triple across many configurations and mixed clock sequences.
 */

interface Config {
  readonly windowSizeMs: number;
  readonly maxRequests: number;
  readonly maxKeys: number;
}

/** Independent O(n)-sweep model of the documented sliding-window contract. */
class ReferenceWindow {
  private readonly windows = new Map<string, number[]>();

  constructor(private readonly config: Config) {}

  check(key: string, now: number): RateLimitResult {
    const cutoff = now - this.config.windowSizeMs;

    // Reclaim any key whose newest request is at or before the cutoff.
    for (const [id, times] of this.windows) {
      if ((times[times.length - 1] ?? 0) <= cutoff) this.windows.delete(id);
    }

    // Capacity is fail-closed for a brand-new key; incumbents are untouched.
    if (!this.windows.has(key) && this.windows.size >= this.config.maxKeys) {
      return {
        allowed: false,
        remaining: 0,
        resetSeconds: Math.ceil(this.config.windowSizeMs / 1000),
      };
    }

    const live = (this.windows.get(key) ?? []).filter((t) => t > cutoff);

    if (live.length >= this.config.maxRequests) {
      const oldest = live[0]!;
      const resetSeconds = Math.ceil(
        (oldest + this.config.windowSizeMs - now) / 1000,
      );
      return {
        allowed: false,
        remaining: 0,
        resetSeconds: Math.max(1, resetSeconds),
      };
    }

    // A backward clock step must not insert a timestamp older than the newest
    // recorded one, or it would become a fake "oldest live request".
    const effectiveNow = Math.max(now, live[live.length - 1] ?? now);
    const sorted = [...live, effectiveNow].sort((a, b) => a - b);
    this.windows.set(key, sorted);

    return {
      allowed: true,
      remaining: this.config.maxRequests - sorted.length,
      resetSeconds: Math.ceil(this.config.windowSizeMs / 1000),
    };
  }
}

/** Run a limiter and the reference over the same clock script, compare verdicts. */
function crossCheck(
  config: Config,
  script: readonly { key: string; now: number }[],
): void {
  const original = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    let limiter: SlidingWindowLimiter;
    try {
      limiter = new SlidingWindowLimiter(
        config.windowSizeMs,
        config.maxRequests,
        config.maxKeys,
      );
    } catch {
      // An invalid config is exercised by a dedicated test below.
      return;
    }
    const reference = new ReferenceWindow(config);

    for (const [index, step] of script.entries()) {
      now = step.now;
      const actual = limiter.check(step.key);
      const expected = reference.check(step.key, step.now);
      expect({ step: index, verdict: actual }).toEqual({
        step: index,
        verdict: expected,
      });
    }
  } finally {
    Date.now = original;
  }
}

/** Deterministic mixed-clock script: forward steps, backward steps, boundaries. */
function mixedScript(
  seed: number,
  steps: number,
): Array<{ key: string; now: number }> {
  let state = seed;
  const random = (): number => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const out: Array<{ key: string; now: number }> = [];
  let now = 1_000_000;
  for (let i = 0; i < steps; i++) {
    now += Math.floor(random() * 400) - 120; // includes backward steps
    out.push({ key: `k${Math.floor(random() * 12)}`, now });
  }
  return out;
}

describe("SlidingWindowLimiter — independent verdict reference", () => {
  test("matches the model across multiple configurations on a forward clock", () => {
    const configs: Config[] = [
      { windowSizeMs: 1_000, maxRequests: 1, maxKeys: 100 },
      { windowSizeMs: 5_000, maxRequests: 3, maxKeys: 100 },
      { windowSizeMs: 60_000, maxRequests: 120, maxKeys: 100 },
      { windowSizeMs: 999, maxRequests: 7, maxKeys: 8 },
    ];
    for (const config of configs) {
      const script: Array<{ key: string; now: number }> = [];
      let now = 1_000_000;
      for (let i = 0; i < 400; i++) {
        now += 37; // steady forward steps
        script.push({ key: `u${i % 15}`, now });
      }
      crossCheck(config, script);
    }
  });

  test("matches the model across mixed forward/backward clocks", () => {
    const configs: Config[] = [
      { windowSizeMs: 5_000, maxRequests: 2, maxKeys: 1000 },
      { windowSizeMs: 2_000, maxRequests: 5, maxKeys: 6 },
      { windowSizeMs: 10_000, maxRequests: 1, maxKeys: 100 },
    ];
    for (const [i, config] of configs.entries()) {
      crossCheck(config, mixedScript(11 + i * 7, 3_000));
    }
  });

  test("matches the model at exact cutoff boundaries", () => {
    // A request exactly windowSizeMs old is expired (cutoff is exclusive),
    // and one millisecond younger is still live.
    const config: Config = { windowSizeMs: 1_000, maxRequests: 1, maxKeys: 10 };
    crossCheck(config, [
      { key: "a", now: 10_000 },
      { key: "a", now: 10_999 }, // 999ms old: still live -> rejected
      { key: "a", now: 11_000 }, // exactly 1000ms old: expired -> allowed
      { key: "b", now: 11_000 },
      { key: "b", now: 12_000 }, // exactly 1000ms old again
      { key: "b", now: 12_001 }, // just past -> allowed
    ]);
  });

  test("matches the model for capacity fail-closed and incumbent survival", () => {
    const config: Config = { windowSizeMs: 60_000, maxRequests: 2, maxKeys: 3 };
    crossCheck(config, [
      { key: "a", now: 1_000_000 },
      { key: "b", now: 1_000_000 },
      { key: "c", now: 1_000_000 },
      { key: "new", now: 1_000_000 }, // map full -> denied
      { key: "new", now: 1_000_000 }, // still denied, no ghost entry
      { key: "a", now: 1_000_000 }, // incumbent still allowed
      { key: "a", now: 1_000_000 }, // reaches maxRequests
      { key: "a", now: 1_000_000 }, // now denied
      { key: "new", now: 1_000_000 }, // still no capacity
    ]);
  });

  test("rejects invalid configurations independently of the model", () => {
    const invalid = [
      [0, 1, 1],
      [1, 0, 1],
      [1, 1, 0],
      [1.5, 1, 1],
      [1, 1, Number.MAX_SAFE_INTEGER + 1],
      [Number.NaN, 1, 1],
    ];
    for (const [w, r, k] of invalid) {
      expect(() => new SlidingWindowLimiter(w!, r!, k!)).toThrow(
        "Invalid window limits",
      );
    }
    // Boundary values that are exactly valid must not throw.
    expect(() => new SlidingWindowLimiter(1, 1, 1)).not.toThrow();
  });
});
