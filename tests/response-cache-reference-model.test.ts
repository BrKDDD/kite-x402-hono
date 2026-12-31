import { createHash } from "crypto";
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  ResponseCacheStore,
  type CachedResponseEntry,
} from "../src/response-caching.js";

const T0 = 1_760_000_000_000;
const MIB = 1024 * 1024;
const MAX_BODY_BYTES = MIB;
const MAX_CACHE_BYTES = 32 * MIB;
const ALLOWED_HEADERS = new Set(["content-type", "content-language"]);

afterEach(() => setSystemTime());

/**
 * Independent specification of ResponseCacheStore. Keeps insertion order,
 * monotonic clock and byte budget in a single staged Map so a rejected write
 * cannot alter live state; the production implementation uses an incremental
 * expiry heap instead. No production method is called to derive expectations.
 */
interface RefEntry {
  readonly body: string;
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly etag: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

interface RefState {
  readonly defaultTtlMs: number;
  readonly maxEntries: number;
  readonly entries: Map<string, RefEntry>;
  clock: number;
}

function refNew(defaultTtlSeconds: number, maxEntries: number): RefState {
  if (!Number.isFinite(defaultTtlSeconds) || defaultTtlSeconds <= 0)
    throw new Error("Invalid cache limits");
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1)
    throw new Error("Invalid cache limits");
  const defaultTtlMs = defaultTtlSeconds * 1000;
  if (!Number.isFinite(defaultTtlMs)) throw new Error("Invalid cache limits");
  return { defaultTtlMs, maxEntries, entries: new Map(), clock: -Infinity };
}

function refObserve(state: RefState, nowMs: number): number {
  if (!Number.isFinite(nowMs)) throw new Error("Invalid cache time");
  state.clock = Math.max(state.clock, nowMs);
  return state.clock;
}

function refEntryCopy(entry: RefEntry): RefEntry {
  return {
    body: entry.body,
    status: entry.status,
    headers: { ...entry.headers },
    etag: entry.etag,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
  };
}

function refGet(state: RefState, nowMs: number, key: string): RefEntry | null {
  const now = refObserve(state, nowMs);
  const entry = state.entries.get(key);
  if (entry === undefined) return null;
  // A deadline equal to now is still live: expiry requires now > expiresAt.
  if (now > entry.expiresAt) {
    state.entries.delete(key);
    return null;
  }
  return refEntryCopy(entry);
}

function refSet(
  state: RefState,
  nowMs: number,
  key: string,
  body: string,
  status: number,
  headers: Record<string, string> = {},
  ttlSeconds?: number,
): RefEntry {
  const bodyBytes = Buffer.byteLength(body);
  if (bodyBytes > MAX_BODY_BYTES)
    throw new Error("Cached response exceeds 1 MiB");
  if (ttlSeconds !== undefined && typeof ttlSeconds !== "number")
    throw new Error("Invalid cache TTL");
  const ttlMs =
    ttlSeconds === undefined ? state.defaultTtlMs : ttlSeconds * 1000;
  const now = refObserve(state, nowMs);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || !Number.isFinite(now + ttlMs))
    throw new Error("Invalid cache TTL");

  const etag = `"${createHash("md5").update(body).digest("hex")}"`;
  const filtered: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (ALLOWED_HEADERS.has(name.toLowerCase())) filtered[name] = value;
  }
  filtered["ETag"] = etag;
  filtered["Cache-Control"] = "private, no-store";
  const entry: RefEntry = {
    body,
    status,
    headers: filtered,
    etag,
    createdAt: now,
    expiresAt: now + ttlMs,
  };

  // Stage against a copy of the live insertion-ordered map.
  const staged = new Map<string, RefEntry>();
  let stagedBytes = 0;
  for (const [id, existing] of state.entries) {
    if (existing.expiresAt >= now) {
      staged.set(id, existing);
      stagedBytes += Buffer.byteLength(existing.body);
    }
  }
  const replacing = staged.has(key);
  if (replacing) stagedBytes -= Buffer.byteLength(staged.get(key)!.body);

  if (staged.size - (replacing ? 1 : 0) >= state.maxEntries) {
    for (const id of staged.keys()) {
      if (id === key) continue;
      staged.delete(id);
      stagedBytes -= Buffer.byteLength(state.entries.get(id)!.body);
      break;
    }
  }

  if (stagedBytes + bodyBytes > MAX_CACHE_BYTES)
    throw new Error("Response cache exceeds 32 MiB");

  // Commit by rebuilding the map with the replaced key at the eviction tail.
  state.entries.clear();
  for (const [id, existing] of staged) {
    if (id !== key) state.entries.set(id, existing);
  }
  state.entries.set(key, entry);
  return refEntryCopy(entry);
}

function refClear(state: RefState, resetClock: boolean): void {
  state.entries.clear();
  if (resetClock) state.clock = -Infinity;
}

function refKey(method: string, path: string, body?: string): string {
  return createHash("sha256")
    .update(JSON.stringify([method.toUpperCase(), path, body ?? ""]))
    .digest("hex");
}

interface CacheInternals {
  cache: Map<string, CachedResponseEntry>;
  cachedBytes: number;
  lastObservedMs: number;
  expiries: Array<{ key: string; expiresAt: number }>;
  expiryIndex: Map<string, number>;
}

function assertMatchesReference(
  actual: ResponseCacheStore,
  ref: RefState,
  probeKeys: readonly string[],
  wallNow: number = ref.clock,
): void {
  // After clear({ resetClock: true }) the monotonic clock is uninitialized,
  // so the next observation uses the wall clock.
  const at = Number.isFinite(ref.clock)
    ? Math.max(ref.clock, wallNow)
    : wallNow;
  setSystemTime(at);
  const internals = actual as unknown as CacheInternals;
  expect(internals.lastObservedMs).toBe(ref.clock);
  expect(internals.cache.size).toBe(ref.entries.size);
  expect(internals.expiries.length).toBe(ref.entries.size);
  expect(internals.expiryIndex.size).toBe(ref.entries.size);

  let expectedBytes = 0;
  for (const entry of ref.entries.values())
    expectedBytes += Buffer.byteLength(entry.body);
  expect(internals.cachedBytes).toBe(expectedBytes);

  // Independently check the min-heap and its reverse index.
  for (let i = 0; i < internals.expiries.length; i++) {
    const node = internals.expiries[i]!;
    expect(internals.expiryIndex.get(node.key)).toBe(i);
    expect(internals.cache.get(node.key)?.expiresAt).toBe(
      ref.entries.get(node.key)?.expiresAt,
    );
    if (i > 0)
      expect(internals.expiries[(i - 1) >> 1]!.expiresAt).toBeLessThanOrEqual(
        node.expiresAt,
      );
  }

  // Reading through get() exercises expiry deletion on both sides in the same
  // order and verifies every observable field, not just body presence.
  for (const key of probeKeys) {
    setSystemTime(at);
    expect(actual.get(key)).toEqual(refGet(ref, at, key));
  }
  expectedBytes = 0;
  for (const entry of ref.entries.values())
    expectedBytes += Buffer.byteLength(entry.body);
  expect(internals.cache.size).toBe(ref.entries.size);
  expect(internals.expiries.length).toBe(ref.entries.size);
  expect(internals.expiryIndex.size).toBe(ref.entries.size);
  expect(internals.cachedBytes).toBe(expectedBytes);
}

describe("ResponseCacheStore independent reference model", () => {
  test("key and ETag derivation match the SHA-256 / MD5 specification", () => {
    const actual = new ResponseCacheStore({ defaultTtlSeconds: 60 });
    const samples: Array<[string, string, string | undefined]> = [
      ["GET", "/v1/data", undefined],
      ["get", "/v1/data", undefined],
      ["POST", "/v1/quote", '{"amount":1}'],
      ["post", "/v1/quote", ""],
      ["PUT", "/x?a=1&b=2", "[]"],
      ["PATCH", "/ünïcödé", " body "],
    ];
    for (const [method, path, body] of samples) {
      expect(actual.generateKey(method, path, body)).toBe(
        refKey(method, path, body),
      );
    }
    for (const content of [
      "",
      "hello",
      JSON.stringify({ ok: true, n: 42 }),
      "é🚀",
      "x".repeat(4096),
    ]) {
      expect(actual.generateEtag(content)).toBe(
        `"${createHash("md5").update(content).digest("hex")}"`,
      );
    }
  });

  test("constructor and write argument validation match the reference", () => {
    const invalidOptions = [
      { defaultTtlSeconds: 0 },
      { defaultTtlSeconds: -1 },
      { defaultTtlSeconds: Number.NaN },
      { defaultTtlSeconds: Number.POSITIVE_INFINITY },
      { defaultTtlSeconds: Number.MAX_VALUE },
      { defaultTtlSeconds: 1, maxEntries: 0 },
      { defaultTtlSeconds: 1, maxEntries: -3 },
      { defaultTtlSeconds: 1, maxEntries: 1.5 },
      { defaultTtlSeconds: 1, maxEntries: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const options of invalidOptions) {
      expect(() => new ResponseCacheStore(options)).toThrow(
        "Invalid cache limits",
      );
      expect(() =>
        refNew(options.defaultTtlSeconds, options.maxEntries ?? 1000),
      ).toThrow("Invalid cache limits");
    }

    setSystemTime(T0);
    const actual = new ResponseCacheStore({ defaultTtlSeconds: 60 });
    const ref = refNew(60, 1000);
    const invalidWrites: Array<[string, string, number | undefined]> = [
      ["too-big", "x".repeat(MAX_BODY_BYTES + 1), undefined],
      ["nan-ttl", "a", Number.NaN],
      ["inf-ttl", "a", Number.POSITIVE_INFINITY],
      ["zero-ttl", "a", 0],
      ["negative-ttl", "a", -1],
    ];
    for (const [key, body, ttl] of invalidWrites) {
      const call = () => actual.set(key, body, 200, {}, ttl);
      const refCall = () => refSet(ref, T0, key, body, 200, {}, ttl);
      expect(call).toThrow();
      expect(refCall).toThrow();
    }
    // Non-number override is rejected explicitly even before arithmetic.
    expect(() =>
      actual.set("str-ttl", "a", 200, {}, "10" as unknown as number),
    ).toThrow("Invalid cache TTL");
    expect(() =>
      refSet(ref, T0, "str-ttl", "a", 200, {}, "10" as unknown as number),
    ).toThrow("Invalid cache TTL");
    assertMatchesReference(actual, ref, ["too-big", "nan-ttl", "str-ttl"]);
  });

  test("header allowlist, ETag, defensive clones and monotonic clock match", () => {
    setSystemTime(T0);
    const actual = new ResponseCacheStore({ defaultTtlSeconds: 10 });
    const ref = refNew(10, 1000);
    const inherited = Object.create({
      "content-type": "inherited/type",
    }) as Record<string, string>;
    inherited["Content-Type"] = "application/json";
    inherited["content-language"] = "en-US";
    inherited["x-secret"] = "do-not-cache";
    inherited["CACHE-CONTROL"] = "public";

    const returned = actual.set("k", "body", 201, inherited);
    const expected = refSet(ref, T0, "k", "body", 201, inherited);
    expect(returned).toEqual(expected);
    expect(returned.headers["x-secret"]).toBeUndefined();
    expect(returned.headers["CACHE-CONTROL"]).toBeUndefined();

    // Mutating both caller input and the returned snapshot cannot poison cache.
    inherited["Content-Type"] = "mutated/type";
    returned.body = "tampered";
    returned.headers["ETag"] = "tampered";
    expect(actual.get("k")).toEqual(expected);

    const fetched = actual.get("k")!;
    fetched.body = "tampered-again";
    fetched.headers["content-language"] = "zz";
    expect(refGet(ref, T0, "k")).toEqual(expected);

    // A clock rollback on a miss or on a rejected write cannot shorten a TTL.
    setSystemTime(T0 - 100_000);
    expect(actual.get("missing")).toBeNull();
    expect(refGet(ref, T0 - 100_000, "missing")).toBeNull();
    expect(() => actual.set("k", "x".repeat(MAX_BODY_BYTES + 1), 200)).toThrow(
      "Cached response exceeds 1 MiB",
    );
    expect(() =>
      refSet(ref, T0 - 100_000, "k", "x".repeat(MAX_BODY_BYTES + 1), 200),
    ).toThrow("Cached response exceeds 1 MiB");
    assertMatchesReference(actual, ref, ["k"]);

    // Exact boundary is live; one millisecond past it is expired.
    setSystemTime(T0 + 10_000);
    expect(actual.get("k")).toEqual(expected);
    expect(refGet(ref, T0 + 10_000, "k")).toEqual(expected);
    setSystemTime(T0 + 10_001);
    expect(actual.get("k")).toBeNull();
    expect(refGet(ref, T0 + 10_001, "k")).toBeNull();
    assertMatchesReference(actual, ref, ["k"]);
  });

  test("byte-budget rollback and clear({ resetClock }) match the reference", () => {
    setSystemTime(T0);
    const actual = new ResponseCacheStore({
      defaultTtlSeconds: 60,
      maxEntries: 40,
    });
    const ref = refNew(60, 40);
    const big = "x".repeat(MIB);
    for (let i = 0; i < 32; i++) {
      const body = i === 0 ? big : "y".repeat(MIB);
      expect(actual.set(`b${i}`, body, 200)).toEqual(
        refSet(ref, T0, `b${i}`, body, 200),
      );
    }
    expect(() => actual.set("overflow", big, 200)).toThrow(
      "Response cache exceeds 32 MiB",
    );
    expect(() => refSet(ref, T0, "overflow", big, 200)).toThrow(
      "Response cache exceeds 32 MiB",
    );
    assertMatchesReference(actual, ref, ["b0", "b31", "overflow"]);

    // A failing replacement must keep the previous paid response intact.
    expect(() => actual.set("b0", "z".repeat(MIB + 1), 200)).toThrow(
      "Cached response exceeds 1 MiB",
    );
    expect(actual.get("b0")?.body).toBe(big);

    // clear keeps the monotonic clock unless resetClock is requested.
    setSystemTime(T0 + 5_000);
    actual.clear();
    refClear(ref, false);
    expect(actual.get("b0")).toBeNull();
    expect(refGet(ref, T0 + 5_000, "b0")).toBeNull();
    setSystemTime(T0 + 1_000);
    expect(actual.set("after", "v", 200)).toEqual(
      refSet(ref, T0 + 1_000, "after", "v", 200),
    );
    assertMatchesReference(actual, ref, ["b0", "after"]);

    actual.clear({ resetClock: true });
    refClear(ref, true);
    setSystemTime(T0);
    expect(actual.set("reclocked", "v", 200)).toEqual(
      refSet(ref, T0, "reclocked", "v", 200),
    );
    assertMatchesReference(actual, ref, ["after", "reclocked"]);
  });

  test("seeded differential histories cover order, capacity, expiry and rollback", () => {
    const seeds = [0x11a5_2026, 0x2b73_c0de, 0x3f19_beef, 0x44d2_4a11];
    const keys = ["k0", "k1", "k2", "k3", "k4", "k5"];
    const ttlChoices = [0.01, 0.02, 0.05, 60];
    const bodyChoices = ["a", "bb", "é🚀", "x".repeat(1024)];

    for (const seed of seeds) {
      let state = seed;
      const random = () => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        return state / 0x1_0000_0000;
      };
      setSystemTime(T0);
      const maxEntries = 2 + Math.floor(random() * 4);
      const actual = new ResponseCacheStore({
        defaultTtlSeconds: 60,
        maxEntries,
      });
      const ref = refNew(60, maxEntries);
      let now = T0;

      for (let step = 0; step < 180; step++) {
        const action = random();
        if (action < 0.62) {
          const key = keys[Math.floor(random() * keys.length)]!;
          const body = bodyChoices[Math.floor(random() * bodyChoices.length)]!;
          const ttl = ttlChoices[Math.floor(random() * ttlChoices.length)]!;
          setSystemTime(now);
          const invoke = () => actual.set(key, body, 200, {}, ttl);
          const invokeRef = () => refSet(ref, now, key, body, 200, {}, ttl);
          let actualError: unknown;
          let refError: unknown;
          try {
            expect(invoke()).toEqual(invokeRef());
          } catch (error) {
            actualError = error;
          }
          try {
            invokeRef();
          } catch (error) {
            refError = error;
          }
          expect(actualError === undefined).toBe(refError === undefined);
          if (actualError !== undefined && refError !== undefined)
            expect((actualError as Error).message).toBe(
              (refError as Error).message,
            );
        } else if (action < 0.88) {
          // Forward jumps, exact-boundary landings and backward rollbacks.
          const delta = Math.floor(random() * 30) - 8;
          now = Math.max(T0, now + delta);
          setSystemTime(now);
        } else if (action < 0.97) {
          const key = keys[Math.floor(random() * keys.length)]!;
          setSystemTime(now);
          expect(actual.get(key)).toEqual(refGet(ref, now, key));
        } else {
          const resetClock = random() < 0.5;
          actual.clear({ resetClock });
          refClear(ref, resetClock);
        }
        assertMatchesReference(actual, ref, keys, now);
      }
    }
  });
});
