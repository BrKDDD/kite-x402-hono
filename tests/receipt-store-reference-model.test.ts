import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  ReceiptStore,
  type ReceiptStoreConfig,
  type StoredReceipt,
} from "../src/receipt-store.js";

const T0 = 1_760_000_000_000;
const UINT256_EXCLUSIVE = 1n << 256n;
const WHITESPACE = new Set([
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x00a0, 0x1680, 0x2000,
  0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009,
  0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
]);

afterEach(() => setSystemTime());

/**
 * Independent specification of ReceiptStore. Uses a staged insertion-ordered
 * Map, a derived payer index and a sort-based expiry sweep instead of the
 * production min-heap with a reverse position table. No production method is
 * called to derive expectations.
 */
interface RefState {
  readonly entries: Map<string, StoredReceipt>;
  readonly payerIndex: Map<string, Set<string>>;
  readonly maxEntries: number;
  readonly retentionMs: number;
}

function refHasOuterWhitespace(value: string): boolean {
  if (value.length === 0) return false;
  const first = value.codePointAt(0)!;
  let lastOffset = value.length - 1;
  if (
    value.charCodeAt(lastOffset) >= 0xdc00 &&
    value.charCodeAt(lastOffset) <= 0xdfff &&
    lastOffset > 0
  )
    lastOffset--;
  const last = value.codePointAt(lastOffset)!;
  return WHITESPACE.has(first) || WHITESPACE.has(last);
}

function refNew(config: ReceiptStoreConfig = {}): RefState {
  const maxEntries = config.maxEntries ?? 5000;
  const retentionMs = config.retentionMs ?? 7 * 24 * 60 * 60 * 1000;
  if (
    !Number.isSafeInteger(maxEntries) ||
    maxEntries < 1 ||
    !Number.isFinite(retentionMs) ||
    retentionMs <= 0
  )
    throw new Error("Invalid receipt limits");
  return {
    entries: new Map(),
    payerIndex: new Map(),
    maxEntries,
    retentionMs,
  };
}

function refCopy(receipt: StoredReceipt): StoredReceipt {
  return {
    txHash: receipt.txHash,
    requestId: receipt.requestId,
    payerAddress: receipt.payerAddress,
    recipientAddress: receipt.recipientAddress,
    amountAtomic: receipt.amountAtomic,
    network: receipt.network,
    timestampMs: receipt.timestampMs,
  };
}

function refRemove(state: RefState, key: string): void {
  const old = state.entries.get(key);
  if (old === undefined) return;
  state.entries.delete(key);
  const index = state.payerIndex.get(old.payerAddress);
  if (index !== undefined) {
    index.delete(key);
    if (index.size === 0) state.payerIndex.delete(old.payerAddress);
  }
}

function refCleanup(state: RefState, now: number): void {
  // Any entry with now - timestampMs >= retentionMs must be gone; sweeping in
  // insertion order yields the same surviving set as the earliest-deadline heap.
  const lapsed: string[] = [];
  for (const [key, entry] of state.entries) {
    if (now - entry.timestampMs >= state.retentionMs) lapsed.push(key);
  }
  for (const key of lapsed) refRemove(state, key);
}

function refValidate(receipt: StoredReceipt): void {
  const fields = [
    receipt.txHash,
    receipt.requestId,
    receipt.payerAddress,
    receipt.recipientAddress,
    receipt.network,
  ];
  for (const field of fields) {
    if (typeof field !== "string" || field.length === 0)
      throw new Error("Invalid receipt");
    if (refHasOuterWhitespace(field)) throw new Error("Invalid receipt");
  }
  if (!Number.isFinite(receipt.timestampMs)) throw new Error("Invalid receipt");
  if (
    typeof receipt.amountAtomic !== "bigint" ||
    receipt.amountAtomic < 0n ||
    receipt.amountAtomic >= UINT256_EXCLUSIVE
  )
    throw new Error("Invalid receipt");
}

function refSave(state: RefState, receipt: StoredReceipt, now: number): void {
  const snapshot = refCopy(receipt);
  refValidate(snapshot);
  refCleanup(state, now);
  const key = snapshot.txHash.toLowerCase();
  refRemove(state, key);
  if (now - snapshot.timestampMs >= state.retentionMs) return;
  const saved: StoredReceipt = {
    ...snapshot,
    txHash: key,
    payerAddress: snapshot.payerAddress.toLowerCase(),
  };
  state.entries.set(key, saved);
  const index = state.payerIndex.get(saved.payerAddress) ?? new Set<string>();
  index.add(key);
  state.payerIndex.set(saved.payerAddress, index);
  while (state.entries.size > state.maxEntries) {
    refRemove(state, state.entries.keys().next().value!);
  }
}

function refGetByTxHash(
  state: RefState,
  txHash: unknown,
  now: number,
): StoredReceipt | undefined {
  if (typeof txHash !== "string") return undefined;
  refCleanup(state, now);
  const entry = state.entries.get(txHash.toLowerCase());
  return entry === undefined ? undefined : refCopy(entry);
}

function refGetByPayer(
  state: RefState,
  payerAddress: unknown,
  now: number,
): StoredReceipt[] {
  if (typeof payerAddress !== "string") return [];
  refCleanup(state, now);
  const hashes = state.payerIndex.get(payerAddress.toLowerCase());
  if (hashes === undefined) return [];
  return Array.from(hashes)
    .map((hash) => state.entries.get(hash))
    .filter((entry): entry is StoredReceipt => entry !== undefined)
    .map(refCopy)
    .sort((a, b) => b.timestampMs - a.timestampMs);
}

function refGetPayerVolume(
  state: RefState,
  payerAddress: unknown,
  now: number,
): bigint {
  if (typeof payerAddress !== "string") return 0n;
  refCleanup(state, now);
  const hashes = state.payerIndex.get(payerAddress.toLowerCase());
  if (hashes === undefined) return 0n;
  let volume = 0n;
  for (const hash of hashes) volume += state.entries.get(hash)!.amountAtomic;
  return volume;
}

interface StoreInternals {
  receipts: Map<string, StoredReceipt>;
  payerIndex: Map<string, Set<string>>;
  expiries: Array<{ key: string; timestampMs: number }>;
  expiryIndex: Map<string, number>;
}

function assertMatchesReference(
  actual: ReceiptStore,
  ref: RefState,
  probeHashes: readonly string[],
  probePayers: readonly string[],
  now: number,
): void {
  const internals = actual as unknown as StoreInternals;
  expect(internals.receipts.size).toBe(ref.entries.size);
  expect(internals.expiries.length).toBe(ref.entries.size);
  expect(internals.expiryIndex.size).toBe(ref.entries.size);

  // Independent reconstruction of the payer index from live receipts.
  const expectedIndex = new Map<string, Set<string>>();
  for (const [key, entry] of ref.entries) {
    const set = expectedIndex.get(entry.payerAddress) ?? new Set<string>();
    set.add(key);
    expectedIndex.set(entry.payerAddress, set);
  }
  expect(internals.payerIndex.size).toBe(expectedIndex.size);
  for (const [payer, hashes] of expectedIndex) {
    expect(Array.from(internals.payerIndex.get(payer) ?? [])).toEqual(
      Array.from(hashes),
    );
  }
  for (const hashes of internals.payerIndex.values())
    expect(hashes.size).toBeGreaterThan(0);

  // Check the min-heap and its reverse position table.
  for (let i = 0; i < internals.expiries.length; i++) {
    const node = internals.expiries[i]!;
    expect(internals.expiryIndex.get(node.key)).toBe(i);
    expect(internals.receipts.get(node.key)?.timestampMs).toBe(
      ref.entries.get(node.key)?.timestampMs,
    );
    if (i > 0)
      expect(internals.expiries[(i - 1) >> 1]!.timestampMs).toBeLessThanOrEqual(
        node.timestampMs,
      );
  }

  setSystemTime(now);
  for (const hash of probeHashes)
    expect(actual.getByTxHash(hash)).toEqual(refGetByTxHash(ref, hash, now));
  for (const payer of probePayers) {
    expect(actual.getByPayer(payer)).toEqual(refGetByPayer(ref, payer, now));
    expect(actual.getPayerVolume(payer)).toBe(
      refGetPayerVolume(ref, payer, now),
    );
  }
  expect(actual.size()).toBe(ref.entries.size);
  expect(internals.receipts.size).toBe(ref.entries.size);
  expect(internals.expiries.length).toBe(ref.entries.size);
  expect(internals.expiryIndex.size).toBe(ref.entries.size);
}

function makeReceipt(overrides: Partial<StoredReceipt> = {}): StoredReceipt {
  return {
    txHash: "0xAAA",
    requestId: "req-1",
    payerAddress: "0xPayerA",
    recipientAddress: "0xSeller",
    amountAtomic: 100n,
    network: "eip155:2368",
    timestampMs: T0,
    ...overrides,
  };
}

describe("ReceiptStore independent reference model", () => {
  test("constructor limits and initial state match the reference", () => {
    const invalid: ReceiptStoreConfig[] = [
      { maxEntries: 0 },
      { maxEntries: -1 },
      { maxEntries: 1.5 },
      { maxEntries: Number.MAX_SAFE_INTEGER + 1 },
      { retentionMs: 0 },
      { retentionMs: -5 },
      { retentionMs: Number.NaN },
      { retentionMs: Number.POSITIVE_INFINITY },
    ];
    for (const config of invalid) {
      expect(() => new ReceiptStore(config)).toThrow("Invalid receipt limits");
      expect(() => refNew(config)).toThrow("Invalid receipt limits");
    }
    setSystemTime(T0);
    const actual = new ReceiptStore({ maxEntries: 1, retentionMs: 1 });
    const ref = refNew({ maxEntries: 1, retentionMs: 1 });
    expect(actual.size()).toBe(ref.entries.size);
    expect(actual.getByTxHash("0xAAA")).toBeUndefined();
    expect(actual.getByPayer("0xPayerA")).toEqual([]);
    expect(actual.getPayerVolume("0xPayerA")).toBe(0n);
  });

  test("validation rejects malformed receipts before touching existing state", () => {
    setSystemTime(T0);
    const actual = new ReceiptStore({ maxEntries: 4, retentionMs: 1000 });
    const ref = refNew({ maxEntries: 4, retentionMs: 1000 });
    refSave(ref, makeReceipt(), T0);
    actual.saveReceipt(makeReceipt());

    const invalidReceipts: Array<[string, Partial<StoredReceipt>]> = [
      ["empty txHash", { txHash: "" }],
      ["non-string txHash", { txHash: 1 as unknown as string }],
      ["leading space txHash", { txHash: " 0xAAA" }],
      ["trailing tab requestId", { requestId: "r1\t" }],
      ["NBSP payerAddress", { payerAddress: "0xPayerA\u00a0" }],
      ["BOM recipient", { recipientAddress: "\ufeff0xSeller" }],
      ["padded network", { network: "eip155:2368 " }],
      ["empty requestId", { requestId: "" }],
      ["empty recipient", { recipientAddress: "" }],
      ["empty network", { network: "" }],
      ["NaN timestamp", { timestampMs: Number.NaN }],
      ["Infinity timestamp", { timestampMs: Number.POSITIVE_INFINITY }],
      ["negative amount", { amountAtomic: -1n }],
      ["uint256 amount", { amountAtomic: UINT256_EXCLUSIVE }],
      ["bigint max+1", { amountAtomic: 1n << 300n }],
      ["number amount", { amountAtomic: 100 as unknown as bigint }],
      ["string amount", { amountAtomic: "100" as unknown as bigint }],
    ];
    for (const [name, patch] of invalidReceipts) {
      const candidate = makeReceipt(patch);
      expect(() => actual.saveReceipt(candidate), name).toThrow(
        "Invalid receipt",
      );
      expect(() => refSave(ref, candidate, T0), name).toThrow(
        "Invalid receipt",
      );
    }
    expect(actual.getByTxHash("0xAAA")).toEqual(
      refGetByTxHash(ref, "0xAAA", T0),
    );
    assertMatchesReference(actual, ref, ["0xAAA"], ["0xPayerA"], T0);
  });

  test("snapshot isolation, case folding and exact retention boundary match", () => {
    setSystemTime(T0);
    const actual = new ReceiptStore({ maxEntries: 5, retentionMs: 100 });
    const ref = refNew({ maxEntries: 5, retentionMs: 100 });
    const input = makeReceipt({
      txHash: "0xABCD",
      payerAddress: "0xPayerUpper",
      amountAtomic: 42n,
    });
    actual.saveReceipt(input);
    refSave(ref, input, T0);
    input.payerAddress = "0xTampered";
    input.amountAtomic = 999n;
    expect(actual.getByTxHash("0xabcd")).toEqual(
      refGetByTxHash(ref, "0xabcd", T0),
    );

    const returned = actual.getByTxHash("0xABCD")!;
    returned.amountAtomic = 12345n;
    const byPayer = actual.getByPayer("0xPAYERUPPER");
    byPayer[0]!.payerAddress = "0xTampered";
    byPayer[0]!.amountAtomic = 54321n;
    expect(actual.getPayerVolume("0xPAYERUPPER")).toBe(42n);
    expect(refGetPayerVolume(ref, "0xPAYERUPPER", T0)).toBe(42n);

    // Whitespace is significant, case is folded.
    const padded = makeReceipt({
      txHash: " 0xABCD",
      payerAddress: "0xPayerUpper ",
    });
    expect(() => actual.saveReceipt(padded)).toThrow("Invalid receipt");
    expect(() => refSave(ref, padded, T0)).toThrow("Invalid receipt");

    // Exact boundary now - timestampMs === retentionMs expires the receipt.
    setSystemTime(T0 + 99);
    expect(actual.getByTxHash("0xABCD")).toEqual(
      refGetByTxHash(ref, "0xABCD", T0 + 99),
    );
    setSystemTime(T0 + 100);
    expect(actual.getByTxHash("0xABCD")).toBeUndefined();
    expect(refGetByTxHash(ref, "0xABCD", T0 + 100)).toBeUndefined();
    expect(actual.size()).toBe(ref.entries.size);

    // An already-expired incoming receipt still removes a live same-key entry.
    setSystemTime(T0 + 200);
    actual.saveReceipt(
      makeReceipt({ txHash: "0xKEEP", timestampMs: T0 + 150 }),
    );
    refSave(
      ref,
      makeReceipt({ txHash: "0xKEEP", timestampMs: T0 + 150 }),
      T0 + 200,
    );
    actual.saveReceipt(makeReceipt({ txHash: "0xkeep", timestampMs: T0 }));
    refSave(ref, makeReceipt({ txHash: "0xkeep", timestampMs: T0 }), T0 + 200);
    assertMatchesReference(
      actual,
      ref,
      ["0xKEEP", "0xABCD"],
      ["0xPayerUpper"],
      T0 + 200,
    );
  });

  test("non-string lookups, FIFO capacity and payer ordering match", () => {
    setSystemTime(T0);
    const actual = new ReceiptStore({ maxEntries: 3, retentionMs: 10_000 });
    const ref = refNew({ maxEntries: 3, retentionMs: 10_000 });
    const nonStrings: unknown[] = [
      null,
      undefined,
      0,
      1,
      false,
      {},
      [],
      { toLowerCase: () => "0xa" },
    ];
    for (const value of nonStrings) {
      expect(actual.getByTxHash(value as string)).toBeUndefined();
      expect(actual.getByPayer(value as string)).toEqual([]);
      expect(actual.getPayerVolume(value as string)).toBe(0n);
    }

    const receipts = [
      makeReceipt({
        txHash: "0xA1",
        payerAddress: "0xP1",
        amountAtomic: 10n,
        timestampMs: T0 + 50,
      }),
      makeReceipt({
        txHash: "0xB2",
        payerAddress: "0xP1",
        amountAtomic: 20n,
        timestampMs: T0 + 10,
      }),
      makeReceipt({
        txHash: "0xC3",
        payerAddress: "0xP1",
        amountAtomic: 30n,
        timestampMs: T0 + 50,
      }),
      makeReceipt({
        txHash: "0xD4",
        payerAddress: "0xP2",
        amountAtomic: 40n,
        timestampMs: T0 + 20,
      }),
    ];
    for (const [i, receipt] of receipts.entries()) {
      setSystemTime(T0 + i);
      actual.saveReceipt(receipt);
      refSave(ref, receipt, T0 + i);
      assertMatchesReference(
        actual,
        ref,
        ["0xA1", "0xB2", "0xC3", "0xD4"],
        ["0xP1", "0xP2"],
        T0 + i,
      );
    }
    expect(actual.getByTxHash("0xA1")).toBeUndefined();
    expect(actual.getByPayer("0xP1").map((r) => r.txHash)).toEqual([
      "0xc3",
      "0xb2",
    ]);
    expect(actual.getPayerVolume("0xP1")).toBe(50n);
    expect(actual.getPayerVolume("0xP2")).toBe(40n);

    // Replacing an existing key moves it to the FIFO tail.
    const replacement = makeReceipt({
      txHash: "0xB2",
      payerAddress: "0xP1",
      amountAtomic: 7n,
      timestampMs: T0 + 5,
    });
    actual.saveReceipt(replacement);
    refSave(ref, replacement, T0 + 5);
    const evict = makeReceipt({
      txHash: "0xE5",
      payerAddress: "0xP3",
      amountAtomic: 1n,
      timestampMs: T0 + 6,
    });
    actual.saveReceipt(evict);
    refSave(ref, evict, T0 + 6);
    assertMatchesReference(
      actual,
      ref,
      ["0xA1", "0xB2", "0xC3", "0xD4", "0xE5"],
      ["0xP1", "0xP2", "0xP3"],
      T0 + 6,
    );
  });

  test("bigint volume, custom payer view and clear match the reference", () => {
    setSystemTime(T0);
    const maxSingle = UINT256_EXCLUSIVE - 1n;
    const actual = new ReceiptStore({ maxEntries: 10, retentionMs: 10_000 });
    const ref = refNew({ maxEntries: 10, retentionMs: 10_000 });
    for (let i = 0; i < 4; i++) {
      const receipt = makeReceipt({
        txHash: `0xSUM${i}`,
        payerAddress: "0xPayerSum",
        amountAtomic: maxSingle,
        timestampMs: T0 + i,
      });
      actual.saveReceipt(receipt);
      refSave(ref, receipt, T0 + i);
    }
    const expected = refGetPayerVolume(ref, "0xPAYERSUM", T0 + 3);
    expect(expected).toBe(maxSingle * 4n);
    expect(expected > UINT256_EXCLUSIVE).toBe(true);
    expect(actual.getPayerVolume("0xPAYERSUM")).toBe(expected);

    // A custom getByPayer view is the basis for the volume total.
    const custom = new ReceiptStore({ maxEntries: 10, retentionMs: 10_000 });
    custom.saveReceipt(
      makeReceipt({ txHash: "0xX1", payerAddress: "0xP", amountAtomic: 5n }),
    );
    custom.saveReceipt(
      makeReceipt({ txHash: "0xX2", payerAddress: "0xP", amountAtomic: 7n }),
    );
    custom.getByPayer = (payer: string) =>
      (
        ReceiptStore.prototype.getByPayer.call(custom, payer) as StoredReceipt[]
      ).slice(0, 1);
    expect(custom.getPayerVolume("0xP")).toBe(5n);

    actual.clear();
    ref.entries.clear();
    ref.payerIndex.clear();
    expect(actual.size()).toBe(0);
    expect(actual.getPayerVolume("0xPAYERSUM")).toBe(0n);
    assertMatchesReference(actual, ref, ["0xSUM0"], ["0xPAYERSUM"], T0 + 3);
    actual.saveReceipt(
      makeReceipt({
        txHash: "0xAFTER",
        payerAddress: "0xPayerSum",
        amountAtomic: 1n,
      }),
    );
    refSave(
      ref,
      makeReceipt({
        txHash: "0xAFTER",
        payerAddress: "0xPayerSum",
        amountAtomic: 1n,
      }),
      T0 + 4,
    );
    assertMatchesReference(
      actual,
      ref,
      ["0xAFTER", "0xSUM0"],
      ["0xPAYERSUM"],
      T0 + 4,
    );
  });

  test("seeded differential histories cover expiry, capacity, overwrite and clock rollback", () => {
    const seeds = [0x19a2_2026, 0x2c41_b1d2, 0x3d77_feed, 0x4e08_c0de];
    const hashes = ["0xH0", "0xH1", "0xH2", "0xH3", "0xH4", "0xH5", "0xH6"];
    const payers = ["0xPayerA", "0xPayerB", "0xPayerC"];
    const amounts = [0n, 1n, 42n, 1_000_000n, UINT256_EXCLUSIVE - 1n];

    for (const seed of seeds) {
      let state = seed;
      const random = () => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        return state / 0x1_0000_0000;
      };
      const maxEntries = 2 + Math.floor(random() * 5);
      const retentionMs = 20 + Math.floor(random() * 60);
      setSystemTime(T0);
      const actual = new ReceiptStore({ maxEntries, retentionMs });
      const ref = refNew({ maxEntries, retentionMs });
      let now = T0;

      for (let step = 0; step < 180; step++) {
        const action = random();
        if (action < 0.55) {
          const hash = hashes[Math.floor(random() * hashes.length)]!;
          const receipt = makeReceipt({
            txHash: random() < 0.5 ? hash : hash.toUpperCase(),
            requestId: `req-${step}`,
            payerAddress: payers[Math.floor(random() * payers.length)]!,
            recipientAddress: "0xSeller",
            amountAtomic: amounts[Math.floor(random() * amounts.length)]!,
            network: "eip155:2368",
            timestampMs: Math.max(T0, now + Math.floor(random() * 40) - 30),
          });
          setSystemTime(now);
          let actualError: unknown;
          let refError: unknown;
          try {
            actual.saveReceipt(receipt);
          } catch (error) {
            actualError = error;
          }
          try {
            refSave(ref, receipt, now);
          } catch (error) {
            refError = error;
          }
          expect(actualError === undefined).toBe(refError === undefined);
        } else if (action < 0.68) {
          now = Math.max(T0, now + Math.floor(random() * 25) - 6);
          setSystemTime(now);
        } else if (action < 0.82) {
          // Exercise non-string and case-folded probes too.
          const probe =
            random() < 0.1
              ? (42 as unknown as string)
              : hashes[Math.floor(random() * hashes.length)]!;
          setSystemTime(now);
          expect(actual.getByTxHash(probe)).toEqual(
            refGetByTxHash(ref, probe, now),
          );
        } else if (action < 0.93) {
          const probe = payers[Math.floor(random() * payers.length)]!;
          setSystemTime(now);
          expect(actual.getByPayer(probe)).toEqual(
            refGetByPayer(ref, probe, now),
          );
          expect(actual.getPayerVolume(probe)).toBe(
            refGetPayerVolume(ref, probe, now),
          );
        } else if (action < 0.97) {
          setSystemTime(now);
          expect(actual.size()).toBe(ref.entries.size);
        } else {
          actual.clear();
          ref.entries.clear();
          ref.payerIndex.clear();
        }
        assertMatchesReference(actual, ref, hashes, payers, now);
      }
    }
  });
});
