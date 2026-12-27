import { describe, expect, test } from "bun:test";

import { RpcCircuitBreakerManager } from "../src/rpc-circuit-breaker.js";

/**
 * Independent state-machine model for `RpcCircuitBreakerManager`.
 *
 * The model never calls the production class to derive expectations. It keeps
 * an immutable ordered array of endpoint records and applies a pure reducer to
 * a deterministic action log. Only the observable contract is pinned:
 * constructor admission, `getActiveEndpoint()`, `recordSuccess()`,
 * `recordFailure()` and `getStatus()`. The internal `currentIndex` rotation
 * has no public getter and never feeds back into endpoint selection, so it is
 * deliberately excluded from the observable model.
 */

interface RefEndpoint {
  readonly url: string;
  readonly failureCount: number;
  readonly lastFailureTime: number;
  readonly isHealthy: boolean;
}

interface RefState {
  readonly endpoints: readonly RefEndpoint[];
  readonly failureThreshold: number;
  readonly cooldownPeriodMs: number;
}

type RefAction =
  | { readonly kind: "active"; readonly now: number }
  | { readonly kind: "success"; readonly url: string }
  | { readonly kind: "failure"; readonly url: string; readonly now: number };

function refConstruct(
  urls: readonly unknown[],
  config?: {
    readonly failureThreshold?: number;
    readonly cooldownPeriodMs?: number;
  },
): RefState {
  if (urls.length === 0) throw new Error("At least one RPC URL is required");
  const unique: string[] = [];
  for (const candidate of urls) {
    if (typeof candidate !== "string" || candidate.trim().length === 0) {
      throw new Error("RPC endpoints must be nonempty strings");
    }
    if (!unique.includes(candidate)) unique.push(candidate);
  }
  const failureThreshold = config?.failureThreshold ?? 3;
  const cooldownPeriodMs = config?.cooldownPeriodMs ?? 30000;
  if (
    !Number.isSafeInteger(failureThreshold) ||
    failureThreshold < 1 ||
    !Number.isFinite(cooldownPeriodMs) ||
    cooldownPeriodMs <= 0
  ) {
    throw new Error("Invalid circuit breaker limits");
  }
  return {
    endpoints: unique.map((url) => ({
      url,
      failureCount: 0,
      lastFailureTime: 0,
      isHealthy: true,
    })),
    failureThreshold,
    cooldownPeriodMs,
  };
}

function refStatus(state: RefState) {
  return state.endpoints.map((ep) => ({
    url: ep.url,
    isHealthy: ep.isHealthy,
    failures: ep.failureCount,
  }));
}

function refActive(
  state: RefState,
  now: number,
): { readonly endpoints: readonly RefEndpoint[]; readonly url: string } {
  if (!Number.isFinite(now)) throw new Error("Invalid circuit breaker clock");
  // Selection scans in configured order and stops at the first healthy
  // endpoint; cooldown recovery is applied only to that scanned prefix.
  // Later endpoints keep their old counters until a future scan reaches them.
  const endpoints = [...state.endpoints];
  for (let i = 0; i < endpoints.length; i++) {
    const ep = endpoints[i]!;
    const recovered =
      !ep.isHealthy && now - ep.lastFailureTime > state.cooldownPeriodMs
        ? { ...ep, isHealthy: true, failureCount: 0 }
        : ep;
    endpoints[i] = recovered;
    if (recovered.isHealthy) return { endpoints, url: recovered.url };
  }
  throw new Error("All RPC circuits are open");
}

function refApply(
  state: RefState,
  action: RefAction,
): { readonly state: RefState; readonly value: string | undefined } {
  if (action.kind === "active") {
    const active = refActive(state, action.now);
    return {
      state: { ...state, endpoints: active.endpoints },
      value: active.url,
    };
  }
  const endpoints = state.endpoints.map((ep) => {
    if (ep.url !== action.url) return ep;
    if (action.kind === "success") {
      return { ...ep, failureCount: 0, isHealthy: true };
    }
    if (!Number.isFinite(action.now)) {
      throw new Error("Invalid circuit breaker clock");
    }
    const lastFailureTime =
      ep.failureCount === 0
        ? action.now
        : Math.max(ep.lastFailureTime, action.now);
    const failureCount = ep.failureCount + 1;
    return {
      ...ep,
      lastFailureTime,
      failureCount,
      isHealthy: failureCount < state.failureThreshold,
    };
  });
  return { state: { ...state, endpoints }, value: undefined };
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function runBoth(
  urls: readonly string[],
  config: {
    readonly failureThreshold: number;
    readonly cooldownPeriodMs: number;
  },
  actions: readonly RefAction[],
): void {
  const production = new RpcCircuitBreakerManager([...urls], { ...config });
  let ref = refConstruct(urls, config);
  expect(production.getStatus()).toEqual(refStatus(ref));
  for (const [index, action] of actions.entries()) {
    let expected: string | undefined;
    let expectedError: string | undefined;
    try {
      const next = refApply(ref, action);
      expected = next.value;
      ref = next.state;
    } catch (error) {
      expectedError = error instanceof Error ? error.message : String(error);
    }
    let actual: string | undefined;
    let actualError: string | undefined;
    try {
      if (action.kind === "active")
        actual = production.getActiveEndpoint(action.now);
      else if (action.kind === "success") production.recordSuccess(action.url);
      else production.recordFailure(action.url, action.now);
    } catch (error) {
      actualError = error instanceof Error ? error.message : String(error);
    }
    expect({ step: index, action, error: actualError }).toEqual({
      step: index,
      action,
      error: expectedError,
    });
    expect(actual).toBe(expected);
    expect(production.getStatus()).toEqual(refStatus(ref));
  }
}

function productionAdmission(
  urls: unknown[],
  config?: Record<string, unknown>,
): void {
  new RpcCircuitBreakerManager(urls as string[], config);
}

describe("RpcCircuitBreakerManager independent reference model", () => {
  test("applies the same constructor admission boundary as the model", () => {
    const badUrls: unknown[][] = [
      [],
      [""],
      ["   "],
      ["https://a.invalid", "\t\n"],
      [null],
      [123],
      [{}],
      ["https://a.invalid", undefined],
    ];
    for (const urls of badUrls) {
      let expectedError: string | undefined;
      try {
        refConstruct(urls);
      } catch (error) {
        expectedError = error instanceof Error ? error.message : String(error);
      }
      expect(expectedError).toBeDefined();
      expect(() => productionAdmission(urls)).toThrow(expectedError);
    }

    const badConfigs: Record<string, unknown>[] = [
      { failureThreshold: 0 },
      { failureThreshold: -1 },
      { failureThreshold: 1.5 },
      { failureThreshold: Number.NaN },
      { failureThreshold: Number.POSITIVE_INFINITY },
      { failureThreshold: Number.MAX_SAFE_INTEGER + 1 },
      { cooldownPeriodMs: 0 },
      { cooldownPeriodMs: -5 },
      { cooldownPeriodMs: Number.NaN },
      { cooldownPeriodMs: Number.POSITIVE_INFINITY },
    ];
    for (const config of badConfigs) {
      expect(() => refConstruct(["https://a.invalid"], config)).toThrow(
        "Invalid circuit breaker limits",
      );
      expect(() => productionAdmission(["https://a.invalid"], config)).toThrow(
        "Invalid circuit breaker limits",
      );
    }

    // Duplicate URLs share one circuit; caller-owned input array is copied.
    const input = [
      "https://a.invalid",
      "https://b.invalid",
      "https://a.invalid",
    ];
    const production = new RpcCircuitBreakerManager(input, {
      failureThreshold: 2,
    });
    input[0] = "https://mutated.invalid";
    expect(production.getStatus()).toEqual([
      { url: "https://a.invalid", isHealthy: true, failures: 0 },
      { url: "https://b.invalid", isHealthy: true, failures: 0 },
    ]);
    expect(
      refConstruct([
        "https://a.invalid",
        "https://b.invalid",
        "https://a.invalid",
      ]).endpoints.length,
    ).toBe(2);
  });

  test("pins cooldown, monotonic failure time, recovery and clock boundaries", () => {
    const urls = ["https://a.invalid", "https://b.invalid"];
    const config = { failureThreshold: 2, cooldownPeriodMs: 100 };
    const actions: RefAction[] = [
      { kind: "failure", url: urls[0]!, now: 1000 },
      { kind: "failure", url: urls[0]!, now: 900 }, // backdated: cannot shorten cooldown
      { kind: "active", now: 1099 },
      { kind: "active", now: 1100 }, // exactly at cooldown from 1000: still open
      { kind: "active", now: 1101 }, // strictly greater cooldown: recovered
      { kind: "failure", url: urls[0]!, now: 2000 },
      { kind: "success", url: urls[0]! }, // success clears count, keeps lastFailureTime
      { kind: "failure", url: urls[0]!, now: 2010 }, // fresh window anchored at 2010
      { kind: "active", now: 2110 },
      { kind: "failure", url: urls[0]!, now: 2200 },
      { kind: "failure", url: urls[1]!, now: 2200 },
      { kind: "failure", url: urls[1]!, now: 2200 },
      { kind: "active", now: 2300 }, // both circuits open at the boundary
      { kind: "failure", url: "https://unknown.invalid", now: Number.NaN }, // unknown URL is a no-op before clock check
      { kind: "active", now: Number.NaN },
      { kind: "failure", url: urls[0]!, now: Number.NaN },
      { kind: "active", now: 2310 },
    ];
    runBoth(urls, config, actions);
  });

  test("recovers only the scanned prefix when an earlier endpoint is already healthy", () => {
    const urls = ["https://a.invalid", "https://b.invalid"];
    const config = { failureThreshold: 1, cooldownPeriodMs: 100 };
    const actions: RefAction[] = [
      { kind: "failure", url: urls[1]!, now: 1000 },
      { kind: "active", now: 1101 }, // a is healthy immediately; b's cooldown is not evaluated yet
      { kind: "failure", url: urls[0]!, now: 1200 },
      { kind: "active", now: 1301 }, // a recovers and stops the scan before b
      { kind: "failure", url: urls[0]!, now: 1302 },
      { kind: "active", now: 1302 }, // a is open, so the scan finally recovers b
    ];
    runBoth(urls, config, actions);
  });

  test("agrees with the model across deterministic mixed operation histories", () => {
    const configs = [
      { failureThreshold: 1, cooldownPeriodMs: 40 },
      { failureThreshold: 2, cooldownPeriodMs: 120 },
      { failureThreshold: 3, cooldownPeriodMs: 300 },
    ];
    const urlSets = [
      ["https://rpc-1.invalid"],
      [
        "https://rpc-1.invalid",
        "https://rpc-2.invalid",
        "https://rpc-1.invalid",
      ],
      [
        "https://rpc-1.invalid",
        "https://rpc-2.invalid",
        "https://rpc-3.invalid",
      ],
    ];
    let totalActions = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const random = seededRandom(seed * 2654435761);
      for (const config of configs) {
        for (const urls of urlSets) {
          const pool = [...new Set(urls)];
          let now = 1000;
          const actions: RefAction[] = [];
          for (let step = 0; step < 80; step++) {
            const roll = random();
            if (roll < 0.4) {
              actions.push({ kind: "active", now });
            } else if (roll < 0.65) {
              actions.push({
                kind: "success",
                url: pool[Math.floor(random() * pool.length)]!,
              });
            } else {
              const delta = Math.floor(random() * 140) - 35;
              now = Math.max(0, now + delta);
              const target =
                random() < 0.1
                  ? "https://unknown.invalid"
                  : pool[Math.floor(random() * pool.length)]!;
              actions.push({ kind: "failure", url: target, now });
            }
          }
          runBoth(urls, config, actions);
          totalActions += actions.length;
        }
      }
    }
    expect(totalActions).toBe(4 * 3 * 3 * 80);
  });
});
