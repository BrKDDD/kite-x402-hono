import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  DEFAULT_FEE_TIERS,
  TieredFeeScheduler,
  type ClientVolumeRecord,
  type FeeTier,
  type TieredFeeSchedulerOptions,
} from "../src/tiered-fee-scheduler.js";

const T0 = 1_780_000_000_000;
const EPOCH_DEFAULT = 30 * 24 * 60 * 60 * 1000;
const CAPACITY = 10_000;

// ECMAScript WhiteSpace + LineTerminator code points used by String.prototype.trim().
const WHITESPACE = new Set([
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x00a0, 0x1680, 0x2000,
  0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009,
  0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
]);

// Explicit lowercasing table for the non-ASCII code points exercised by this suite.
const UNICODE_LOWER = new Map<number, string>([
  [0x00c4, "\u00e4"],
  [0x00c5, "\u00e5"],
  [0x0130, "i\u0307"],
  [0x03a3, "\u03c3"],
]);

afterEach(() => setSystemTime());

/**
 * Independent specification of TieredFeeScheduler.
 *
 * No production method is called to derive expectations. The reference uses:
 *   - a selection sort for tier ordering (production uses Array.prototype.sort),
 *   - a full snapshot scan for expiry sweeps (production uses an insertion-order
 *     break on the first live record),
 *   - an explicit code-point table for trim/lowercase (production uses built-ins),
 *   - a plain insertion-ordered Map of records plus a separate monotonic clock.
 */
interface RefTier {
  readonly name: string;
  readonly min: bigint;
  readonly bps: number;
}

interface RefRecord {
  readonly clientAddress: string;
  readonly cumulativeVolumeAtomic: bigint;
  readonly txCount: number;
  readonly lastUpdatedMs: number;
}

interface RefState {
  readonly tiers: RefTier[];
  readonly epochTtlMs: number;
  readonly records: Map<string, RefRecord>;
  lastObservedNow: number;
}

function refLower(value: string): string {
  let out = "";
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x41 && cp <= 0x5a) out += String.fromCharCode(cp + 0x20);
    else if (UNICODE_LOWER.has(cp)) out += UNICODE_LOWER.get(cp)!;
    else out += ch;
  }
  return out;
}

function refHasOuterWhitespace(value: string): boolean {
  const first = value.codePointAt(0);
  if (first === undefined || WHITESPACE.has(first)) return true;
  let lastOffset = value.length - 1;
  if (
    value.charCodeAt(lastOffset) >= 0xdc00 &&
    value.charCodeAt(lastOffset) <= 0xdfff &&
    lastOffset > 0
  )
    lastOffset--;
  const last = value.codePointAt(lastOffset);
  return last === undefined || WHITESPACE.has(last);
}

function refClientKey(address: unknown): string | null {
  if (typeof address !== "string") return null;
  if (address.length === 0 || refHasOuterWhitespace(address)) return null;
  return refLower(address);
}

function refRequireClientKey(address: unknown): string {
  if (!address) throw new Error("Missing client");
  const key = refClientKey(address);
  if (key === null) {
    if (typeof address !== "string")
      throw new Error("Client address must be a string");
    throw new Error("Invalid client address");
  }
  return key;
}

function refNew(options: TieredFeeSchedulerOptions = {}): RefState {
  const epochTtlMs = options.epochTtlMs ?? EPOCH_DEFAULT;
  if (!Number.isFinite(epochTtlMs) || epochTtlMs <= 0)
    throw new Error("Invalid volume TTL");

  const rawTiers = options.tiers ?? DEFAULT_FEE_TIERS;
  const snapshots: RefTier[] = rawTiers.map((tier) => {
    const name = tier.name;
    const min = tier.minCumulativeVolumeAtomic;
    const bps = tier.discountBps;
    if (
      typeof min !== "bigint" ||
      min < 0n ||
      !Number.isInteger(bps) ||
      bps < 0 ||
      bps > 10000
    )
      throw new Error("Invalid fee tier");
    return { name, min, bps };
  });

  // Selection sort descending by threshold; ties keep original input order.
  const remaining = snapshots.slice();
  const ordered: RefTier[] = [];
  while (remaining.length > 0) {
    let best = 0;
    for (let i = 1; i < remaining.length; i++) {
      if (remaining[i]!.min > remaining[best]!.min) best = i;
    }
    ordered.push(remaining.splice(best, 1)[0]!);
  }

  return {
    tiers: ordered,
    epochTtlMs,
    records: new Map(),
    lastObservedNow: Number.NEGATIVE_INFINITY,
  };
}

function refNow(state: RefState, wallNow: number): number {
  if (!Number.isFinite(wallNow)) throw new Error("Invalid fee scheduler clock");
  state.lastObservedNow = Math.max(state.lastObservedNow, wallNow);
  return state.lastObservedNow;
}

function refSweep(state: RefState, now: number): void {
  for (const [key, record] of [...state.records]) {
    if (now - record.lastUpdatedMs > state.epochTtlMs)
      state.records.delete(key);
  }
}

function refActiveRecord(
  state: RefState,
  key: string,
  wallNow: number,
): RefRecord | undefined {
  const now = refNow(state, wallNow);
  const record = state.records.get(key);
  if (!record) return undefined;
  if (now - record.lastUpdatedMs > state.epochTtlMs) {
    state.records.delete(key);
    return undefined;
  }
  return record;
}

function refRecordPayment(
  state: RefState,
  clientAddress: unknown,
  settledAmountAtomic: unknown,
  wallNow: number,
): RefRecord {
  const key = refRequireClientKey(clientAddress);
  if (typeof settledAmountAtomic !== "bigint")
    throw new Error("Settled amount must be a bigint");
  if (settledAmountAtomic < 0n) throw new Error("Negative settled amount");

  const now = refNow(state, wallNow);
  refSweep(state, now);
  if (!state.records.has(key) && state.records.size >= CAPACITY)
    throw new Error("Client capacity reached");

  const existing = state.records.get(key);
  const record: RefRecord =
    !existing || now - existing.lastUpdatedMs > state.epochTtlMs
      ? {
          clientAddress: key,
          cumulativeVolumeAtomic: settledAmountAtomic as bigint,
          txCount: 1,
          lastUpdatedMs: now,
        }
      : {
          clientAddress: key,
          cumulativeVolumeAtomic:
            existing.cumulativeVolumeAtomic + (settledAmountAtomic as bigint),
          txCount: existing.txCount + 1,
          lastUpdatedMs: now,
        };

  state.records.delete(key);
  state.records.set(key, record);
  return { ...record };
}

function refCalculateFee(
  state: RefState,
  clientAddress: unknown,
  baseAmountAtomic: unknown,
  wallNow: number,
) {
  const key = refRequireClientKey(clientAddress);
  const active = refActiveRecord(state, key, wallNow);
  const activeVolume = active ? active.cumulativeVolumeAtomic : 0n;

  if (typeof baseAmountAtomic !== "bigint")
    throw new Error("Fee amount must be a bigint");
  if (baseAmountAtomic < 0n) throw new Error("Negative fee");

  let tier: RefTier = { name: "Standard", min: 0n, bps: 0 };
  for (const candidate of state.tiers) {
    if (activeVolume >= candidate.min) {
      tier = candidate;
      break;
    }
  }
  const base = baseAmountAtomic as bigint;
  const discountAtomic = (base * BigInt(tier.bps)) / 10000n;
  return {
    clientAddress: key,
    tierName: tier.name,
    baseAmountAtomic: base,
    discountBps: tier.bps,
    discountAtomic,
    finalAmountAtomic: base - discountAtomic,
    cumulativeVolumeAtomic: activeVolume,
  };
}

function refGetClientRecord(
  state: RefState,
  clientAddress: unknown,
  wallNow: number,
): RefRecord | undefined {
  const key = refClientKey(clientAddress);
  if (key === null) return undefined;
  const record = refActiveRecord(state, key, wallNow);
  return record ? { ...record } : undefined;
}

function refClear(
  state: RefState,
  options: { resetClock?: boolean } = {},
): void {
  state.records.clear();
  if (options.resetClock) state.lastObservedNow = Number.NEGATIVE_INFINITY;
}

/** White-box equality: private state plus Map insertion order must match the spec. */
function assertStateMatches(
  actual: TieredFeeScheduler,
  expected: RefState,
): void {
  const internals = actual as unknown as {
    tiers: FeeTier[];
    epochTtlMs: number;
    clientVolumes: Map<string, ClientVolumeRecord>;
    lastObservedNow: number;
  };
  expect(internals.epochTtlMs).toBe(expected.epochTtlMs);
  expect(internals.lastObservedNow).toBe(expected.lastObservedNow);
  expect(
    internals.tiers.map((tier) => ({
      name: tier.name,
      min: tier.minCumulativeVolumeAtomic,
      bps: tier.discountBps,
    })),
  ).toEqual(
    expected.tiers.map((tier) => ({
      name: tier.name,
      min: tier.min,
      bps: tier.bps,
    })),
  );
  expect([...internals.clientVolumes.keys()]).toEqual([
    ...expected.records.keys(),
  ]);
  for (const [key, record] of expected.records) {
    expect(internals.clientVolumes.get(key)).toEqual(record);
  }
}

function withBrokenClock(fn: () => void): void {
  const original = Date.now;
  Date.now = () => Number.NaN;
  try {
    fn();
  } finally {
    Date.now = original;
  }
}

/** Seed the same starting record in both implementations without calling production methods. */
function seedRecord(
  actual: TieredFeeScheduler,
  expected: RefState,
  record: RefRecord,
): void {
  const internals = actual as unknown as {
    clientVolumes: Map<string, ClientVolumeRecord>;
  };
  actual.clear();
  expected.records.clear();
  internals.clientVolumes.set(record.clientAddress, { ...record });
  expected.records.set(record.clientAddress, { ...record });
}

/** Compare both returned values and thrown error messages. */
function expectSameOutcome(
  actualFn: () => unknown,
  expectedFn: () => unknown,
): void {
  let actualResult: unknown;
  let actualError: string | null = null;
  let expectedResult: unknown;
  let expectedError: string | null = null;
  try {
    actualResult = actualFn();
  } catch (error) {
    actualError = (error as Error).message;
  }
  try {
    expectedResult = expectedFn();
  } catch (error) {
    expectedError = (error as Error).message;
  }
  expect(actualError).toBe(expectedError);
  if (actualError === null) expect(actualResult).toEqual(expectedResult);
}

describe("TieredFeeScheduler independent reference model", () => {
  test("constructor validation, tier snapshot isolation and client key contract", () => {
    setSystemTime(new Date(T0));

    for (const bad of [0, -1, Number.NaN, Infinity, -Infinity]) {
      expect(() => new TieredFeeScheduler({ epochTtlMs: bad })).toThrow(
        "Invalid volume TTL",
      );
      expect(() => refNew({ epochTtlMs: bad })).toThrow("Invalid volume TTL");
    }
    for (const bad of ["100", {}, []]) {
      expect(
        () =>
          new TieredFeeScheduler({
            epochTtlMs: bad as unknown as number,
          }),
      ).toThrow("Invalid volume TTL");
      expect(() => refNew({ epochTtlMs: bad as unknown as number })).toThrow(
        "Invalid volume TTL",
      );
    }

    const badTiers: unknown[] = [
      [{ name: "X", minCumulativeVolumeAtomic: 1, discountBps: 0 }],
      [{ name: "X", minCumulativeVolumeAtomic: -1n, discountBps: 0 }],
      [{ name: "X", minCumulativeVolumeAtomic: 0n, discountBps: -1 }],
      [{ name: "X", minCumulativeVolumeAtomic: 0n, discountBps: 10001 }],
      [{ name: "X", minCumulativeVolumeAtomic: 0n, discountBps: 12.5 }],
      [{ name: "X", minCumulativeVolumeAtomic: 0n, discountBps: NaN }],
      [{ name: "X", minCumulativeVolumeAtomic: 0n, discountBps: Infinity }],
      [{ name: "X", minCumulativeVolumeAtomic: 0n, discountBps: "0" }],
      [{ name: "X", minCumulativeVolumeAtomic: "0", discountBps: 0 }],
    ];
    for (const tiers of badTiers) {
      expect(
        () => new TieredFeeScheduler({ tiers: tiers as FeeTier[] }),
      ).toThrow("Invalid fee tier");
      expect(() => refNew({ tiers: tiers as FeeTier[] })).toThrow(
        "Invalid fee tier",
      );
    }

    // Tiers are snapshotted at construction; external mutations cannot shift the waterfall.
    const ownedTiers: FeeTier[] = [
      { name: "Base", minCumulativeVolumeAtomic: 0n, discountBps: 0 },
      { name: "Mid", minCumulativeVolumeAtomic: 500n, discountBps: 1200 },
      { name: "Top", minCumulativeVolumeAtomic: 5000n, discountBps: 3000 },
    ];
    const options: TieredFeeSchedulerOptions = { tiers: ownedTiers };
    const actual = new TieredFeeScheduler(options);
    const expected = refNew(options);
    assertStateMatches(actual, expected);

    ownedTiers[1]!.discountBps = 9999;
    ownedTiers[1]!.minCumulativeVolumeAtomic = 10n ** 40n;
    ownedTiers[2]!.name = "Mutated";
    ownedTiers.push({
      name: "Injected",
      minCumulativeVolumeAtomic: 0n,
      discountBps: 10000,
    });
    options.tiers = [
      { name: "Replaced", minCumulativeVolumeAtomic: 0n, discountBps: 10000 },
    ];
    assertStateMatches(actual, expected);

    for (const volume of [0n, 1n, 499n, 500n, 4999n, 5000n, 10n ** 30n]) {
      seedRecord(actual, expected, {
        clientAddress: "0xclient",
        cumulativeVolumeAtomic: volume,
        txCount: 1,
        lastUpdatedMs: T0,
      });
      expect(actual.calculateFee("0xClient", 10_000n)).toEqual(
        refCalculateFee(expected, "0xClient", 10_000n, T0),
      );
    }

    // Ties on threshold preserve input order; no zero-threshold tier falls back to Standard.
    const tied: FeeTier[] = [
      { name: "First", minCumulativeVolumeAtomic: 100n, discountBps: 500 },
      { name: "Second", minCumulativeVolumeAtomic: 100n, discountBps: 2500 },
      { name: "High", minCumulativeVolumeAtomic: 1000n, discountBps: 7500 },
    ];
    const tiedActual = new TieredFeeScheduler({ tiers: tied });
    const tiedExpected = refNew({ tiers: tied });
    assertStateMatches(tiedActual, tiedExpected);
    for (const volume of [0n, 100n, 999n, 1000n]) {
      seedRecord(tiedActual, tiedExpected, {
        clientAddress: "0xa",
        cumulativeVolumeAtomic: volume,
        txCount: 1,
        lastUpdatedMs: T0,
      });
      expect(tiedActual.calculateFee("0xA", 1000n)).toEqual(
        refCalculateFee(tiedExpected, "0xA", 1000n, T0),
      );
    }

    // Client key validation: falsy -> "Missing client", non-string -> "Client address must be a string".
    for (const bad of [null, undefined, "", 0, false, NaN]) {
      expect(() => actual.recordPayment(bad as string, 1n)).toThrow(
        "Missing client",
      );
      expect(() => expected && refRecordPayment(expected, bad, 1n, T0)).toThrow(
        "Missing client",
      );
    }
    for (const bad of [1, 123n, true, {}, [], new String("0xA"), Symbol("x")]) {
      expect(() => actual.recordPayment(bad as string, 1n)).toThrow(
        "Client address must be a string",
      );
      expect(() => refRecordPayment(expected, bad, 1n, T0)).toThrow(
        "Client address must be a string",
      );
    }
    for (const bad of [
      " ",
      "\t",
      "\u00a0",
      " 0xA",
      "0xA ",
      "\u30000xA\u3000",
      "0xA\n",
    ]) {
      expect(() => actual.recordPayment(bad, 1n)).toThrow(
        "Invalid client address",
      );
      expect(() => refRecordPayment(expected, bad, 1n, T0)).toThrow(
        "Invalid client address",
      );
      expect(actual.getClientRecord(bad)).toBeUndefined();
      expect(refGetClientRecord(expected, bad, T0)).toBeUndefined();
      expect(() => actual.calculateFee(bad, 1n)).toThrow(
        "Invalid client address",
      );
      expect(() => refCalculateFee(expected, bad, 1n, T0)).toThrow(
        "Invalid client address",
      );
    }
    assertStateMatches(actual, expected);
  });

  test("monotonic clock, exact TTL boundary and clock-failure propagation", () => {
    setSystemTime(new Date(T0));
    const actual = new TieredFeeScheduler({ epochTtlMs: 1000 });
    const expected = refNew({ epochTtlMs: 1000 });

    expect(actual.recordPayment("0xA", 100n)).toEqual(
      refRecordPayment(expected, "0xA", 100n, T0),
    );

    // Wall clock rollback cannot move the observed time backwards.
    setSystemTime(new Date(T0 - 50_000));
    expect(actual.recordPayment("0xA", 50n)).toEqual(
      refRecordPayment(expected, "0xA", 50n, T0 - 50_000),
    );
    assertStateMatches(actual, expected);
    expect(actual.getClientRecord("0xA")).toEqual(
      refGetClientRecord(expected, "0xA", T0 - 50_000),
    );

    // Exact TTL boundary is still active; TTL + 1 expires it.
    setSystemTime(new Date(T0 + 1000));
    expect(actual.getClientRecord("0xA")).toEqual(
      refGetClientRecord(expected, "0xA", T0 + 1000),
    );
    assertStateMatches(actual, expected);
    expect(actual.calculateFee("0xA", 1000n)).toEqual(
      refCalculateFee(expected, "0xA", 1000n, T0 + 1000),
    );

    // A payment arriving at the exact TTL boundary still accumulates into the same epoch.
    const boundaryActual = new TieredFeeScheduler({ epochTtlMs: 1000 });
    const boundaryExpected = refNew({ epochTtlMs: 1000 });
    expect(boundaryActual.recordPayment("0xB", 10n)).toEqual(
      refRecordPayment(boundaryExpected, "0xB", 10n, T0 + 1000),
    );
    setSystemTime(new Date(T0 + 2000));
    expect(boundaryActual.recordPayment("0xB", 5n)).toEqual(
      refRecordPayment(boundaryExpected, "0xB", 5n, T0 + 2000),
    );
    assertStateMatches(boundaryActual, boundaryExpected);

    setSystemTime(new Date(T0 + 1001));
    expect(actual.getClientRecord("0xA")).toBeUndefined();
    expect(refGetClientRecord(expected, "0xA", T0 + 1001)).toBeUndefined();
    assertStateMatches(actual, expected);
    expect(actual.calculateFee("0xA", 1000n)).toEqual(
      refCalculateFee(expected, "0xA", 1000n, T0 + 1001),
    );
    assertStateMatches(actual, expected);

    // An expired record must not be carried forward; a fresh payment starts a new epoch.
    expect(actual.recordPayment("0xA", 7n)).toEqual(
      refRecordPayment(expected, "0xA", 7n, T0 + 1001),
    );
    assertStateMatches(actual, expected);

    // Invalid clock is rejected before amount validation, and affects record reads too.
    withBrokenClock(() => {
      expect(() => actual.recordPayment("0xA", 1n)).toThrow(
        "Invalid fee scheduler clock",
      );
      expect(() => refRecordPayment(expected, "0xA", 1n, Number.NaN)).toThrow(
        "Invalid fee scheduler clock",
      );
      expect(() =>
        actual.calculateFee("0xA", "bad" as unknown as bigint),
      ).toThrow("Invalid fee scheduler clock");
      expect(() => refCalculateFee(expected, "0xA", "bad", Number.NaN)).toThrow(
        "Invalid fee scheduler clock",
      );
      expect(() => actual.getClientRecord("0xA")).toThrow(
        "Invalid fee scheduler clock",
      );
      expect(() => refGetClientRecord(expected, "0xA", Number.NaN)).toThrow(
        "Invalid fee scheduler clock",
      );
      // Invalid client key short-circuits before the clock is consulted.
      expect(actual.getClientRecord(" bad ")).toBeUndefined();
      expect(refGetClientRecord(expected, " bad ", Number.NaN)).toBeUndefined();
    });
    assertStateMatches(actual, expected);

    // clear({ resetClock: true }) releases the monotonic floor after a wall-clock correction.
    actual.clear({ resetClock: true });
    refClear(expected, { resetClock: true });
    setSystemTime(new Date(T0 - 10_000));
    expect(actual.recordPayment("0xA", 3n)).toEqual(
      refRecordPayment(expected, "0xA", 3n, T0 - 10_000),
    );
    assertStateMatches(actual, expected);
  });

  test("recordPayment validation atomicity, snapshot isolation and Unicode folding", () => {
    setSystemTime(new Date(T0));
    const actual = new TieredFeeScheduler();
    const expected = refNew();

    expect(actual.recordPayment("0xA", 11n)).toEqual(
      refRecordPayment(expected, "0xA", 11n, T0),
    );
    assertStateMatches(actual, expected);

    const invalidAmounts: unknown[] = [
      undefined,
      null,
      1,
      "1",
      "1n",
      1.5,
      true,
      {},
      [],
      1n - 2n,
      -(1n << 256n),
    ];
    for (const amount of invalidAmounts) {
      const message =
        typeof amount === "bigint" && amount < 0n
          ? "Negative settled amount"
          : "Settled amount must be a bigint";
      expect(() => actual.recordPayment("0xA", amount as bigint)).toThrow(
        message,
      );
      expect(() => refRecordPayment(expected, "0xA", amount, T0)).toThrow(
        message,
      );
      assertStateMatches(actual, expected);
    }

    // Returned record is a defensive copy; mutating it cannot corrupt the ledger.
    const returned = actual.recordPayment("0xa", 22n);
    const refReturned = refRecordPayment(expected, "0xa", 22n, T0);
    expect(returned).toEqual(refReturned);
    returned.cumulativeVolumeAtomic = 999_999n;
    returned.txCount = 999;
    returned.clientAddress = "0xTampered";
    returned.lastUpdatedMs = 0;
    assertStateMatches(actual, expected);
    expect(actual.getClientRecord("0xA")).toEqual(refReturned);
    expect(refReturned.cumulativeVolumeAtomic).toBe(33n);

    // Case folding with ASCII and explicit Unicode mappings; internal whitespace stays intact.
    const cases: Array<[string, string]> = [
      ["0xAbCd", "0xabcd"],
      ["0XAB", "0xab"],
      ["0xÄB", "0xäb"],
      ["\u00c5", "\u00e5"],
      ["\u0130", "i\u0307"],
      ["\u03a3", "\u03c3"],
      ["a b", "a b"],
      ["a\u0000b", "a\u0000b"],
    ];
    for (const [input, folded] of cases) {
      expect(actual.recordPayment(input, 5n)).toEqual(
        refRecordPayment(expected, input, 5n, T0),
      );
      expect(actual.getClientRecord(input)?.clientAddress).toBe(folded);
      expect(refGetClientRecord(expected, input, T0)?.clientAddress).toBe(
        folded,
      );
      assertStateMatches(actual, expected);
    }

    // Bigint accumulation well beyond uint256 and the JavaScript safe-integer range.
    const huge = 1n << 300n;
    expect(actual.recordPayment("0xHuge", huge)).toEqual(
      refRecordPayment(expected, "0xHuge", huge, T0),
    );
    expect(actual.recordPayment("0xHUGE", huge + 17n)).toEqual(
      refRecordPayment(expected, "0xHUGE", huge + 17n, T0),
    );
    expect(actual.getClientRecord("0xhuge")).toEqual(
      refGetClientRecord(expected, "0xhuge", T0),
    );
    assertStateMatches(actual, expected);
  });

  test("calculateFee waterfall, bigint floor discount and validation order", () => {
    setSystemTime(new Date(T0));
    const configs: FeeTier[][] = [
      DEFAULT_FEE_TIERS,
      [{ name: "Only", minCumulativeVolumeAtomic: 0n, discountBps: 10000 }],
      [
        { name: "Base", minCumulativeVolumeAtomic: 0n, discountBps: 333 },
        { name: "Mid", minCumulativeVolumeAtomic: 1000n, discountBps: 6666 },
        { name: "Top", minCumulativeVolumeAtomic: 5000n, discountBps: 9999 },
      ],
      [{ name: "NoZero", minCumulativeVolumeAtomic: 100n, discountBps: 5000 }],
    ];
    const volumes = [
      0n,
      1n,
      99n,
      100n,
      999n,
      1000n,
      4999n,
      5000n,
      10_000_000n,
      50_000_000n,
      200_000_000n,
      1_000_000_000n,
    ];
    const bases = [
      0n,
      1n,
      2n,
      3n,
      99n,
      100n,
      10_000n,
      (1n << 256n) - 1n,
      1n << 256n,
      10n ** 40n,
    ];

    for (const tiers of configs) {
      const actual = new TieredFeeScheduler({ tiers });
      const expected = refNew({ tiers });
      assertStateMatches(actual, expected);
      for (const volume of volumes) {
        seedRecord(actual, expected, {
          clientAddress: "0xfeepayer",
          cumulativeVolumeAtomic: volume,
          txCount: 1,
          lastUpdatedMs: T0,
        });
        assertStateMatches(actual, expected);
        for (const base of bases) {
          expect(actual.calculateFee("0xFEEPAYER", base)).toEqual(
            refCalculateFee(expected, "0xFEEPAYER", base, T0),
          );
        }
      }
      assertStateMatches(actual, expected);
    }

    const actual = new TieredFeeScheduler();
    const expected = refNew();
    for (const bad of [undefined, null, 1, "1", true, {}, []]) {
      expect(() => actual.calculateFee("0xA", bad as bigint)).toThrow(
        "Fee amount must be a bigint",
      );
      expect(() => refCalculateFee(expected, "0xA", bad, T0)).toThrow(
        "Fee amount must be a bigint",
      );
      assertStateMatches(actual, expected);
    }
    for (const negative of [-1n, -(1n << 200n)]) {
      expect(() => actual.calculateFee("0xA", negative)).toThrow(
        "Negative fee",
      );
      expect(() => refCalculateFee(expected, "0xA", negative, T0)).toThrow(
        "Negative fee",
      );
      assertStateMatches(actual, expected);
    }
  });

  test("capacity ceiling, sweep-before-capacity and clear reuse", () => {
    setSystemTime(new Date(T0));
    const actual = new TieredFeeScheduler({ epochTtlMs: 1000 });
    const expected = refNew({ epochTtlMs: 1000 });

    for (let i = 0; i < CAPACITY; i++) {
      const key = `0xc${i.toString(16)}`;
      expect(actual.recordPayment(key, BigInt(i))).toEqual(
        refRecordPayment(expected, key, BigInt(i), T0),
      );
    }
    assertStateMatches(actual, expected);

    // New client cannot enter while 10,000 active records exist.
    expect(() => actual.recordPayment("0xOverflow", 1n)).toThrow(
      "Client capacity reached",
    );
    expect(() => refRecordPayment(expected, "0xOverflow", 1n, T0)).toThrow(
      "Client capacity reached",
    );
    assertStateMatches(actual, expected);

    // An existing client can still be credited at full capacity, and moves to the tail.
    expect(actual.recordPayment("0xc0", 5n)).toEqual(
      refRecordPayment(expected, "0xc0", 5n, T0),
    );
    assertStateMatches(actual, expected);

    // At exact TTL all 10,000 records remain live; at TTL + 1 they sweep away.
    setSystemTime(new Date(T0 + 1000));
    expect(() => actual.recordPayment("0xOverflow", 1n)).toThrow(
      "Client capacity reached",
    );
    expect(() =>
      refRecordPayment(expected, "0xOverflow", 1n, T0 + 1000),
    ).toThrow("Client capacity reached");
    setSystemTime(new Date(T0 + 1001));
    expect(actual.recordPayment("0xOverflow", 9n)).toEqual(
      refRecordPayment(expected, "0xOverflow", 9n, T0 + 1001),
    );
    assertStateMatches(actual, expected);

    // getClientRecord returns a defensive copy and does not renew the epoch.
    const snap = actual.getClientRecord("0xOverflow");
    expect(snap).toEqual(refGetClientRecord(expected, "0xOverflow", T0 + 1001));
    snap!.cumulativeVolumeAtomic = -42n;
    expect(actual.getClientRecord("0xOverflow")).toEqual(
      refGetClientRecord(expected, "0xOverflow", T0 + 1001),
    );
    assertStateMatches(actual, expected);

    actual.clear();
    refClear(expected);
    assertStateMatches(actual, expected);
    setSystemTime(new Date(T0 + 1002));
    expect(actual.recordPayment("0xOverflow", 3n)).toEqual(
      refRecordPayment(expected, "0xOverflow", 3n, T0 + 1002),
    );
    assertStateMatches(actual, expected);
  });

  test("mixed-history differential fuzz across four seeds", () => {
    const keys = [
      "0xAlpha",
      "0xALPHA",
      "0xBeta",
      "0xBeta ",
      "0xGamma",
      "0xGAMMA",
      "a b",
      "0xÄB",
      "0xäb",
      "0xZ",
    ];
    const tierSets: FeeTier[][] = [
      DEFAULT_FEE_TIERS,
      [
        { name: "S", minCumulativeVolumeAtomic: 0n, discountBps: 0 },
        { name: "A", minCumulativeVolumeAtomic: 50n, discountBps: 1250 },
        { name: "B", minCumulativeVolumeAtomic: 500n, discountBps: 9999 },
      ],
    ];

    for (let seed = 1; seed <= 4; seed++) {
      let state = seed * 0x9e3779b9;
      const next = (): number => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state;
      };
      const options: TieredFeeSchedulerOptions = {
        tiers: tierSets[seed % tierSets.length]!,
        epochTtlMs: 100 + seed * 37,
      };
      const actual = new TieredFeeScheduler(options);
      const expected = refNew(options);
      let wallNow = T0 + seed * 1000;
      setSystemTime(new Date(wallNow));
      assertStateMatches(actual, expected);

      for (let step = 0; step < 180; step++) {
        const op = next() % 100;
        const key = keys[next() % keys.length]!;
        if (op < 38) {
          const amount = (BigInt(next() % 400) * 3n) << BigInt(next() % 90);
          expectSameOutcome(
            () => actual.recordPayment(key, amount),
            () => refRecordPayment(expected, key, amount, wallNow),
          );
        } else if (op < 70) {
          const base = (BigInt(next() % 5000) + 1n) << BigInt(next() % 120);
          expectSameOutcome(
            () => actual.calculateFee(key, base),
            () => refCalculateFee(expected, key, base, wallNow),
          );
        } else if (op < 88) {
          expectSameOutcome(
            () => actual.getClientRecord(key),
            () => refGetClientRecord(expected, key, wallNow),
          );
        } else if (op < 94) {
          wallNow += next() % (expected.epochTtlMs * 2);
          setSystemTime(new Date(wallNow));
        } else if (op < 97) {
          actual.clear();
          refClear(expected);
        } else {
          wallNow = Math.max(T0, wallNow - (next() % 500));
          setSystemTime(new Date(wallNow));
        }
        assertStateMatches(actual, expected);
      }
    }
  });
});
