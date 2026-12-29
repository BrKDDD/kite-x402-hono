import { describe, expect, test } from "bun:test";
import {
  PaymentAuthCache,
  type CachedAuthEntry,
} from "../src/cache/payment-auth-cache.js";

/**
 * Independent state-machine reference model for PaymentAuthCache.
 *
 * It never calls the production class to derive expectations. State is an
 * immutable insertion-ordered entry list (LRU order), an insertion-ordered
 * expiry list, and a nondecreasing clock watermark. A deterministic mixed
 * history injects a shared clock (including backward jumps and invalid values)
 * and compares the size and every probe lookup after each operation.
 */

interface RefState {
  readonly ttlMs: number;
  readonly maxEntries: number;
  readonly entries: readonly (readonly [string, CachedAuthEntry])[];
  readonly expiryOrder: readonly string[];
  readonly lastObservedMs: number | undefined;
}

type RefClock =
  | { readonly ok: true; readonly now: number }
  | { readonly ok: false };

function refAdvanceClock(state: RefState, observed: number): RefClock {
  if (!Number.isFinite(observed) || observed < 0) return { ok: false };
  const now =
    state.lastObservedMs === undefined
      ? observed
      : Math.max(state.lastObservedMs, observed);
  return { ok: true, now };
}

function refRemove(state: RefState, key: string): RefState {
  return {
    ...state,
    entries: state.entries.filter(([k]) => k !== key),
    expiryOrder: state.expiryOrder.filter((k) => k !== key),
  };
}

function refGet(
  state: RefState,
  observed: number,
  key: string,
):
  | { readonly value: CachedAuthEntry | null; readonly state: RefState }
  | undefined {
  const clock = refAdvanceClock(state, observed);
  if (!clock.ok) return undefined;
  const next = { ...state, lastObservedMs: clock.now };
  if (typeof key !== "string") return { value: null, state: next };
  const found = next.entries.find(([k]) => k === key);
  if (found === undefined) return { value: null, state: next };
  if (clock.now >= found[1].expiresAt) {
    return { value: null, state: refRemove(next, key) };
  }
  // A hit refreshes LRU position only; expiry order stays unchanged.
  return {
    value: { ...found[1] },
    state: {
      ...next,
      entries: [...next.entries.filter(([k]) => k !== key), found],
    },
  };
}

function refSet(
  state: RefState,
  observed: number,
  key: string,
  payerAddress: string,
  scheme: string,
): { readonly ok: true; readonly state: RefState } | { readonly ok: false } {
  const clock = refAdvanceClock(state, observed);
  if (!clock.ok) return { ok: false };
  if (
    typeof key !== "string" ||
    typeof payerAddress !== "string" ||
    typeof scheme !== "string"
  ) {
    return { ok: false };
  }
  const expiresAt = clock.now + state.ttlMs;
  if (!Number.isSafeInteger(expiresAt)) return { ok: false };

  let next: RefState = {
    ...state,
    lastObservedMs: clock.now,
    entries: state.entries.filter(([k]) => k !== key),
    expiryOrder: state.expiryOrder.filter((k) => k !== key),
  };
  if (next.entries.length >= state.maxEntries) {
    for (const k of next.expiryOrder) {
      const entry = next.entries.find(([candidate]) => candidate === k);
      if (entry === undefined) continue;
      if (entry[1].expiresAt > clock.now) break;
      next = refRemove(next, k);
    }
  }
  if (next.entries.length >= state.maxEntries) {
    const oldest = next.entries[0];
    if (oldest !== undefined) next = refRemove(next, oldest[0]);
  }
  const entry: CachedAuthEntry = {
    payerAddress,
    scheme,
    verifiedAt: clock.now,
    expiresAt,
  };
  return {
    ok: true,
    state: {
      ...next,
      entries: [...next.entries, [key, entry]],
      expiryOrder: [...next.expiryOrder, key],
    },
  };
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

function pick<T>(random: () => number, pool: readonly T[]): T {
  return pool[Math.floor(random() * pool.length)]!;
}

const KEY_POOL = [
  "",
  "0xaaa",
  "0xAAA",
  "0xbbb",
  "0xccc",
  "0xddd",
  "0xeee",
  "key:0",
];
const PAYER_POOL = ["0xPayerA", "0xpayera", "0xPayerB", ""];
const SCHEME_POOL = ["x402", "exact", ""];

function withClock<T>(clockRef: { current: number }, fn: () => T): T {
  const realDateNow = Date.now;
  Date.now = () => clockRef.current;
  try {
    return fn();
  } finally {
    Date.now = realDateNow;
  }
}

function compareState(
  cache: PaymentAuthCache,
  state: RefState,
  observed: number,
): void {
  expect(cache.size()).toBe(state.entries.length);
  if (!Number.isFinite(observed) || observed < 0) return;
  const probes = ["", "0xaaa", "0xAAA", "0xbbb", "0xccc", "0xddd"];
  for (const key of probes) {
    const expected = refGet(state, observed, key);
    expect(expected).toBeDefined();
    const actual = cache.get(key);
    expect(actual).toEqual(expected!.value);
    // Both sides apply the same hit side effect (LRU refresh / expiry removal).
    expect(cache.size()).toBe(expected!.state.entries.length);
    Object.assign(state, expected!.state);
  }
}

describe("payment auth cache independent reference model", () => {
  test("rejects invalid limits before storing anything", () => {
    for (const ttlMs of [
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 2,
    ]) {
      expect(() => new PaymentAuthCache(ttlMs, 10)).toThrow();
    }
    for (const maxEntries of [
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 2,
    ]) {
      expect(() => new PaymentAuthCache(1000, maxEntries)).toThrow();
    }
    expect(() => new PaymentAuthCache(1000, 1)).not.toThrow();
  });

  test("rejects invalid clock and non-string arguments without mutating state", () => {
    const clockRef = { current: 1000 };
    withClock(clockRef, () => {
      const cache = new PaymentAuthCache(100, 3);
      let state: RefState = {
        entries: [],
        expiryOrder: [],
        lastObservedMs: undefined,
        ttlMs: 100,
        maxEntries: 3,
      };
      cache.set("0xaaa", "0xPayerA");
      const first = refSet(state, 1000, "0xaaa", "0xPayerA", "x402");
      expect(first.ok).toBe(true);
      if (first.ok) state = { ...first.state, ttlMs: 100, maxEntries: 3 };

      for (const invalid of [
        [null, "0xPayerA", "x402"],
        ["0xbbb", 123, "x402"],
        ["0xbbb", "0xPayerA", null],
      ]) {
        expect(() =>
          cache.set(
            invalid[0] as string,
            invalid[1] as string,
            invalid[2] as string,
          ),
        ).toThrow();
        expect(
          refSet(
            state,
            clockRef.current,
            ...(invalid as [string, string, string]),
          ).ok,
        ).toBe(false);
        compareState(cache, state, clockRef.current);
      }

      for (const badClock of [NaN, Infinity, -Infinity, -1]) {
        clockRef.current = badClock;
        expect(() => cache.get("0xaaa")).toThrow();
        expect(() => cache.set("0xbbb", "0xPayerA")).toThrow();
        expect(refGet(state, badClock, "0xaaa")).toBeUndefined();
        expect(refSet(state, badClock, "0xbbb", "0xPayerA", "x402").ok).toBe(
          false,
        );
        expect(cache.size()).toBe(1);
      }
      clockRef.current = 1000;
      compareState(cache, state, clockRef.current);
    });
  });

  test("expires at the exact boundary and never extends lifetime on a backward clock", () => {
    const clockRef = { current: 10_000 };
    withClock(clockRef, () => {
      const cache = new PaymentAuthCache(100, 4);
      let state: RefState = {
        entries: [],
        expiryOrder: [],
        lastObservedMs: undefined,
        ttlMs: 100,
        maxEntries: 4,
      };
      cache.set("0xaaa", "0xPayerA", "exact");
      const first = refSet(state, 10_000, "0xaaa", "0xPayerA", "exact");
      expect(first.ok).toBe(true);
      if (first.ok) state = { ...first.state, ttlMs: 100, maxEntries: 4 };

      clockRef.current = 9_000; // backward jump must not extend expiry
      expect(cache.get("0xaaa")).toEqual(state.entries[0]![1]);
      const hit = refGet(state, 9_000, "0xaaa")!;
      state = { ...(hit.state as RefState) };
      expect(cache.get("0xaaa")?.expiresAt).toBe(10_100);

      clockRef.current = 10_099;
      expect(cache.get("0xaaa")).toEqual(state.entries[0]![1]);
      const before = refGet(state, 10_099, "0xaaa")!;
      state = { ...(before.state as RefState) };

      clockRef.current = 10_100; // exact expiry boundary
      expect(cache.get("0xaaa")).toBeNull();
      const expired = refGet(state, 10_100, "0xaaa")!;
      expect(expired.value).toBeNull();
      state = { ...(expired.state as RefState) };
      expect(cache.size()).toBe(0);
      compareState(cache, state, clockRef.current);
    });
  });

  test("purges expired entries before LRU eviction and supports the empty-string key", () => {
    const clockRef = { current: 0 };
    withClock(clockRef, () => {
      const cache = new PaymentAuthCache(50, 2);
      let state: RefState = {
        entries: [],
        expiryOrder: [],
        lastObservedMs: undefined,
        ttlMs: 50,
        maxEntries: 2,
      };
      const apply = (key: string, payer: string, scheme = "x402") => {
        const outcome = refSet(state, clockRef.current, key, payer, scheme);
        expect(outcome.ok).toBe(true);
        if (outcome.ok) state = { ...outcome.state, ttlMs: 50, maxEntries: 2 };
        cache.set(key, payer, scheme);
        compareState(cache, state, clockRef.current);
      };

      apply("", "0xPayerA");
      apply("0xbbb", "0xPayerB");
      clockRef.current = 50;
      apply("0xccc", "0xPayerC"); // both expired entries purged first
      expect(cache.size()).toBe(1);
      expect(cache.get("0xccc")?.payerAddress).toBe("0xPayerC");

      clockRef.current = 51;
      apply("0xddd", "0xPayerD");
      expect(cache.size()).toBe(2);
      expect(cache.get("")).toBeNull(); // LRU evicted the empty-string key by expiry check
      const evict = refGet(state, 51, "")!;
      expect(evict.value).toBeNull();
      state = { ...(evict.state as RefState) };
      compareState(cache, state, clockRef.current);
    });
  });

  test("returns defensive copies and refreshes LRU on hits", () => {
    const clockRef = { current: 100 };
    withClock(clockRef, () => {
      const cache = new PaymentAuthCache(100, 2);
      cache.set("0xaaa", "0xPayerA");
      cache.set("0xbbb", "0xPayerB");
      const first = cache.get("0xaaa")!;
      first.payerAddress = "0xMUTATED";
      expect(cache.get("0xaaa")?.payerAddress).toBe("0xPayerA");

      clockRef.current = 150;
      cache.set("0xccc", "0xPayerC"); // 0xbbb is LRU (0xaaa was refreshed)
      expect(cache.get("0xbbb")).toBeNull();
      expect(cache.get("0xaaa")?.payerAddress).toBe("0xPayerA");
      expect(cache.get("0xccc")?.payerAddress).toBe("0xPayerC");
    });
  });

  test("agrees with the model over deterministic mixed histories", () => {
    let operations = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const random = seededRandom(seed * 2654435761);
      const ttlMs = 5 + Math.floor(random() * 20);
      const maxEntries = 1 + Math.floor(random() * 4);
      const cache = new PaymentAuthCache(ttlMs, maxEntries);
      const clockRef = { current: 1000 };
      let state: RefState = {
        entries: [],
        expiryOrder: [],
        lastObservedMs: undefined,
        ttlMs,
        maxEntries,
      };
      withClock(clockRef, () => {
        for (let step = 0; step < 120; step++) {
          // Include backward jumps, exact boundary hits and invalid clocks.
          const clockRoll = random();
          if (clockRoll < 0.05) clockRef.current = -1;
          else if (clockRoll < 0.1) clockRef.current = NaN;
          else if (clockRoll < 0.2)
            clockRef.current = Math.max(
              0,
              clockRef.current - Math.floor(random() * 15),
            );
          else clockRef.current += Math.floor(random() * 12);

          const op = random();
          if (op < 0.55) {
            const key = pick(random, KEY_POOL);
            const payer = pick(random, PAYER_POOL);
            const scheme = pick(random, SCHEME_POOL);
            const expected = refSet(
              state,
              clockRef.current,
              key,
              payer,
              scheme,
            );
            if (expected.ok) {
              cache.set(key, payer, scheme);
              state = { ...expected.state, ttlMs, maxEntries };
            } else {
              expect(() => cache.set(key, payer, scheme)).toThrow();
            }
          } else if (op < 0.9) {
            const key = pick(random, KEY_POOL);
            const expected = refGet(state, clockRef.current, key);
            if (expected === undefined) {
              expect(() => cache.get(key)).toThrow();
            } else {
              expect(cache.get(key)).toEqual(expected.value);
              state = { ...expected.state, ttlMs, maxEntries };
            }
          } else {
            expect(cache.size()).toBe(state.entries.length);
          }
          compareState(cache, state, clockRef.current);
          operations++;
        }
      });
    }
    expect(operations).toBe(480);
  });
});
