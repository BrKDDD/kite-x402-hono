import { describe, expect, test } from "bun:test";
import {
  SettlementReconciler,
  type SettlementQuery,
  type SettlementReceipt,
} from "../src/settlement-reconciler.js";

/**
 * Independent state-machine reference model for SettlementReconciler.
 *
 * It never calls the production class (or `tryParseAtomicAmount`) to derive an
 * expectation. State is an immutable FIFO list of stored receipts plus the
 * effective network binding; every operation derives its result from that list
 * alone. A deterministic mixed history replays record / query / lookup / clear
 * against both implementations and compares size, summary, and every read path
 * after each step, so index drift, eviction order, case folding, amount
 * aggregation and query filtering cannot diverge silently.
 */

interface RefStored extends SettlementReceipt {
  readonly amountAtomic: bigint;
}

interface RefState {
  readonly ordered: readonly RefStored[];
  readonly boundNetwork: string | undefined;
}

type RefOutcome =
  | { readonly ok: true; readonly state: RefState }
  | { readonly ok: false; readonly error: string };

const UINT256_EXCLUSIVE = 1n << 256n;
const MAX_DIGITS = 256;

function refParseAtomic(amount: unknown): bigint | null {
  let value: bigint;
  if (typeof amount === "bigint") {
    value = amount;
  } else if (typeof amount === "number") {
    if (!Number.isSafeInteger(amount)) return null;
    value = BigInt(amount);
  } else if (typeof amount === "string") {
    if (amount.length > MAX_DIGITS || !/^\d+$/.test(amount)) return null;
    value = BigInt(amount);
  } else {
    return null;
  }
  return value >= 0n && value < UINT256_EXCLUSIVE ? value : null;
}

function refIsTrimmedString(value: unknown): value is string {
  return typeof value === "string" && value.trim() === value;
}

function refRecord(
  state: RefState,
  capacity: number,
  constructorNetwork: string | undefined,
  input: SettlementReceipt,
): RefOutcome {
  if (input === null || typeof input !== "object") {
    return { ok: false, error: "Invalid settlement receipt" };
  }
  // One-shot snapshot of the untrusted input.
  const errorReason: unknown = input.errorReason;
  const snapshot: SettlementReceipt = {
    txHash: input.txHash,
    payer: input.payer,
    payTo: input.payTo,
    amount: input.amount,
    network: input.network,
    timestamp: input.timestamp,
    success: input.success,
    ...(errorReason === undefined
      ? {}
      : { errorReason: errorReason as string }),
  };
  if (errorReason !== undefined && typeof errorReason !== "string") {
    return { ok: false, error: "Invalid settlement error reason" };
  }
  if (typeof snapshot.success !== "boolean") {
    return { ok: false, error: "Invalid settlement success flag" };
  }
  if (!refIsTrimmedString(snapshot.txHash) || snapshot.txHash.length === 0) {
    return { ok: false, error: "Invalid transaction hash" };
  }
  if (!refIsTrimmedString(snapshot.payer)) {
    return { ok: false, error: "Invalid settlement payer" };
  }
  if (!refIsTrimmedString(snapshot.payTo)) {
    return { ok: false, error: "Invalid settlement recipient" };
  }
  if (!refIsTrimmedString(snapshot.network) || snapshot.network.length === 0) {
    return { ok: false, error: "Invalid settlement network" };
  }

  const effectiveBound = constructorNetwork ?? state.boundNetwork;
  if (effectiveBound !== undefined && snapshot.network !== effectiveBound) {
    return { ok: false, error: "Settlement network mismatch" };
  }
  const parsedAmount = refParseAtomic(snapshot.amount);
  if (snapshot.success && parsedAmount === null) {
    return { ok: false, error: "Invalid settlement amount" };
  }
  if (!Number.isFinite(snapshot.timestamp)) {
    return { ok: false, error: "Invalid settlement timestamp" };
  }

  const txKey = snapshot.txHash.toLowerCase();
  if (state.ordered.some((r) => r.txHash.toLowerCase() === txKey)) {
    return { ok: true, state }; // duplicate: no eviction, no re-binding
  }
  const stored: RefStored = { ...snapshot, amountAtomic: parsedAmount ?? 0n };
  const retained =
    state.ordered.length >= capacity ? state.ordered.slice(1) : state.ordered;
  return {
    ok: true,
    state: {
      ordered: [...retained, stored],
      boundNetwork: effectiveBound ?? stored.network,
    },
  };
}

function refGetByTxHash(
  state: RefState,
  txHash: string,
): RefStored | undefined {
  if (typeof txHash !== "string") return undefined;
  const key = txHash.toLowerCase();
  const found = state.ordered.find((r) => r.txHash.toLowerCase() === key);
  return found === undefined ? undefined : { ...found };
}

function refGetByPayer(state: RefState, payer: string): RefStored[] {
  if (typeof payer !== "string") return [];
  const key = payer.toLowerCase();
  return state.ordered
    .filter((r) => r.payer.toLowerCase() === key)
    .map((r) => ({ ...r }));
}

function refQuery(
  state: RefState,
  filter: SettlementQuery,
): RefStored[] | undefined {
  if (filter === null || typeof filter !== "object" || Array.isArray(filter))
    return undefined;
  const payer: unknown = filter.payer;
  const matchEmptyPayer: unknown = filter.matchEmptyPayer;
  const success: unknown = filter.success;
  const limit: unknown = filter.limit;

  if (payer != null && typeof payer !== "string") return undefined;
  if (success !== undefined && typeof success !== "boolean") return undefined;
  if (
    limit !== undefined &&
    (!Number.isSafeInteger(limit) || (limit as number) < 0)
  ) {
    return undefined;
  }

  let matches: readonly RefStored[];
  if (
    (typeof payer === "string" && payer.length > 0) ||
    (payer === "" && matchEmptyPayer === true)
  ) {
    matches = refGetByPayer(state, payer);
  } else {
    matches = state.ordered.map((r) => ({ ...r }));
  }
  if (success !== undefined) {
    matches = matches.filter((r) => r.success === success);
  }
  if (limit !== undefined) {
    matches = matches.slice(0, limit as number);
  }
  return matches.map((r) => ({ ...r }));
}

function refSummary(state: RefState) {
  let total = 0n;
  let successful = 0;
  let failed = 0;
  for (const receipt of state.ordered) {
    if (receipt.success) {
      successful++;
      total += receipt.amountAtomic;
    } else {
      failed++;
    }
  }
  return {
    totalSettledAmount: total,
    successfulSettlements: successful,
    failedSettlements: failed,
    uniquePayersCount: new Set(state.ordered.map((r) => r.payer.toLowerCase()))
      .size,
  };
}

function makeReceipt(
  overrides: Partial<SettlementReceipt> = {},
): SettlementReceipt {
  return {
    txHash: "0xaaa",
    payer: "0xPayerA",
    payTo: "0xPayTo",
    amount: "100",
    network: "eip155:2368",
    timestamp: 1,
    success: true,
    ...overrides,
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

const TX_HASH_POOL: unknown[] = [
  "0xAAA",
  "0xaaa",
  "0xBBB",
  "0xbbb",
  "0xCCC",
  "0xDDD",
  "0xEEE",
  "0x111",
  "0x222",
  "0x333",
  "0xAAA ",
  " 0xAAA",
  "",
  null,
  123,
];
const PAYER_POOL: unknown[] = [
  "0xPayerA",
  "0xpayera",
  "0xPayerB",
  "0xpayerb",
  "0xPayerC",
  "",
  " 0xPayerA",
  "0xPayerA ",
  null,
  42,
];
const PAY_TO_POOL: unknown[] = ["0xPayTo", "0xpayto", "", " 0xPayTo", null, 7];
const AMOUNT_POOL: unknown[] = [
  "0",
  0n,
  "100",
  100,
  100n,
  "1000",
  "115792089237316195423570985008687907853269984665640564039457584007913129639935", // 2^256 - 1
  "115792089237316195423570985008687907853269984665640564039457584007913129639936", // 2^256
  "9007199254740993",
  9007199254740993,
  1.5,
  "-5",
  "1e6",
  "01",
  "",
  null,
  {},
  true,
];
const NETWORK_POOL: unknown[] = [
  "eip155:2368",
  "eip155:2366",
  "",
  " eip155:2368",
  "eip155:2368 ",
  null,
];
const SUCCESS_POOL: unknown[] = [true, true, false, "true", 1, null];
const TIMESTAMP_POOL: unknown[] = [
  0,
  1,
  1e12,
  NaN,
  Infinity,
  -Infinity,
  "1",
  null,
];
const ERROR_POOL: unknown[] = [undefined, "verify failed", 42, null];
const PROBE_QUERIES: SettlementQuery[] = [
  {},
  { success: true },
  { success: false },
  { limit: 0 },
  { limit: 2 },
  { payer: "", matchEmptyPayer: true },
  { payer: "0xPayerA" },
  { payer: "0xpayera" },
];

function pick<T>(random: () => number, pool: readonly T[]): T {
  return pool[Math.floor(random() * pool.length)]!;
}

function compareState(reconciler: SettlementReconciler, state: RefState): void {
  expect(reconciler.size()).toBe(state.ordered.length);
  expect(reconciler.getSummary()).toEqual(refSummary(state));
  for (const filter of PROBE_QUERIES) {
    expect(reconciler.query(filter)).toEqual(refQuery(state, filter)!);
  }
  for (const hash of [
    "0xAAA",
    "0xaaa",
    "0xBBB",
    "0xCCC",
    "0xDDD",
    "0x111",
    "",
  ]) {
    expect(reconciler.getByTxHash(hash)).toEqual(refGetByTxHash(state, hash));
  }
  for (const payer of ["0xPayerA", "0xpayera", "0xPayerB", ""]) {
    expect(reconciler.getByPayer(payer)).toEqual(refGetByPayer(state, payer));
  }
}

describe("settlement reconciler independent reference model", () => {
  test("rejects the same malformed constructor and record inputs without mutating state", () => {
    for (const capacity of [
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 2,
    ]) {
      expect(() => new SettlementReconciler(capacity)).toThrow();
    }
    for (const network of ["", " eip155:2368", "eip155:2368 ", 2368, null]) {
      expect(
        () => new SettlementReconciler(10, network as unknown as string),
      ).toThrow();
    }

    const reconciler = new SettlementReconciler(4, "eip155:2368");
    const state: RefState = { ordered: [], boundNetwork: "eip155:2368" };
    const invalidFields: Array<Partial<SettlementReceipt>> = [
      { txHash: "" as string },
      { txHash: " 0x1 " as string },
      { txHash: 123 as unknown as string },
      { payer: " 0xPayerA" as string },
      { payer: 42 as unknown as string },
      { payTo: "0xPayTo " as string },
      { payTo: null as unknown as string },
      { network: "" as string },
      { network: " eip155:2368" as string },
      { network: "eip155:2366" as string },
      { success: "true" as unknown as boolean },
      { success: 1 as unknown as boolean },
      { errorReason: 42 as unknown as string },
      { errorReason: null as unknown as string },
      { timestamp: NaN },
      { timestamp: Infinity },
      { timestamp: "1" as unknown as number },
      {
        amount:
          "115792089237316195423570985008687907853269984665640564039457584007913129639936",
      },
      { amount: 9007199254740993 },
      { amount: 1.5 },
      { amount: "-5" },
      { amount: "1e6" },
      { amount: null as unknown as string },
    ];
    for (const invalid of invalidFields) {
      const candidate = makeReceipt(invalid);
      const outcome = refRecord(state, 4, "eip155:2368", candidate);
      expect(outcome.ok).toBe(false);
      expect(() => reconciler.record(candidate)).toThrow();
      compareState(reconciler, state);
    }
    expect(() =>
      reconciler.record(null as unknown as SettlementReceipt),
    ).toThrow();
    expect(() =>
      reconciler.record("0x1" as unknown as SettlementReceipt),
    ).toThrow();
    compareState(reconciler, state);
  });

  test("bounds successful uint256 amounts while failed receipts stay permissive", () => {
    const reconciler = new SettlementReconciler();
    let state: RefState = { ordered: [], boundNetwork: undefined };
    const maxUint256 = (1n << 256n) - 1n;
    const cases: SettlementReceipt[] = [
      makeReceipt({ txHash: "0xmax", amount: maxUint256 }),
      makeReceipt({ txHash: "0xzero", amount: 0n }),
      makeReceipt({ txHash: "0xpad", amount: "00042" }),
      makeReceipt({ txHash: "0xfail", amount: "not-a-number", success: false }),
      makeReceipt({
        txHash: "0xfailhuge",
        amount: 9007199254740993,
        success: false,
      }),
    ];
    for (const candidate of cases) {
      const outcome = refRecord(state, 100, undefined, candidate);
      expect(outcome.ok).toBe(true);
      if (outcome.ok) state = outcome.state;
      reconciler.record(candidate);
      compareState(reconciler, state);
    }
    expect(reconciler.getByTxHash("0xfail")?.amountAtomic).toBe(0n);
    expect(reconciler.getByTxHash("0xfailhuge")?.amountAtomic).toBe(0n);
    expect(reconciler.getSummary().totalSettledAmount).toBe(maxUint256 + 42n);
    expect(() =>
      reconciler.record(
        makeReceipt({ txHash: "0xoverflow", amount: 1n << 256n }),
      ),
    ).toThrow();
    compareState(reconciler, state);
  });

  test("evicts FIFO and keeps case-folded payer indexes aligned", () => {
    const capacity = 3;
    const reconciler = new SettlementReconciler(capacity, "eip155:2368");
    let state: RefState = { ordered: [], boundNetwork: "eip155:2368" };
    const history: SettlementReceipt[] = [
      makeReceipt({ txHash: "0xAAA", payer: "0xPayerA", amount: "1" }),
      makeReceipt({ txHash: "0xBBB", payer: "0xpayera", amount: "2" }),
      makeReceipt({ txHash: "0xCCC", payer: "0xPayerB", amount: "3" }),
      makeReceipt({ txHash: "0xaaa", payer: "0xPayerA", amount: "999" }), // duplicate, no eviction
      makeReceipt({ txHash: "0xDDD", payer: "0xPayerB", amount: "4" }), // evicts 0xAAA
      makeReceipt({ txHash: "0xEEE", payer: "0xPayerC", amount: "5" }), // evicts 0xBBB
      makeReceipt({ txHash: "0xFFF", payer: "0xPAYERB", amount: "6" }), // evicts 0xCCC
    ];
    for (const candidate of history) {
      const outcome = refRecord(state, capacity, "eip155:2368", candidate);
      expect(outcome.ok).toBe(true);
      if (outcome.ok) state = outcome.state;
      reconciler.record(candidate);
      compareState(reconciler, state);
    }
    expect(reconciler.size()).toBe(3);
    expect(reconciler.getByPayer("0xPayerA")).toEqual([]);
    expect(reconciler.getByPayer("0xpayera")).toEqual([]);
    expect(reconciler.getSummary().uniquePayersCount).toBe(2);
    expect(reconciler.getSummary().totalSettledAmount).toBe(15n);
  });

  test("binds the network on the first accepted receipt and preserves the binding across clear", () => {
    const reconciler = new SettlementReconciler();
    let state: RefState = { ordered: [], boundNetwork: undefined };
    const outcome = refRecord(
      state,
      10,
      undefined,
      makeReceipt({ txHash: "0xfirst", network: "eip155:2368" }),
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) state = outcome.state;
    reconciler.record(
      makeReceipt({ txHash: "0xfirst", network: "eip155:2368" }),
    );
    compareState(reconciler, state);

    const rejected = makeReceipt({ txHash: "0xother", network: "eip155:2366" });
    expect(refRecord(state, 10, undefined, rejected).ok).toBe(false);
    expect(() => reconciler.record(rejected)).toThrow();
    compareState(reconciler, state);

    reconciler.clear();
    state = { ordered: [], boundNetwork: state.boundNetwork };
    compareState(reconciler, state);
    expect(() => reconciler.record(rejected)).toThrow();
    const accepted = makeReceipt({
      txHash: "0xafter-clear",
      network: "eip155:2368",
    });
    const next = refRecord(state, 10, undefined, accepted);
    expect(next.ok).toBe(true);
    if (next.ok) state = next.state;
    reconciler.record(accepted);
    compareState(reconciler, state);
  });

  test("array filters are rejected before any payer field is read", () => {
    const reconciler = new SettlementReconciler();
    const receipt = makeReceipt();
    reconciler.record(receipt);
    const state = refRecord(
      { ordered: [], boundNetwork: undefined },
      10,
      undefined,
      receipt,
    );
    if (!state.ok) throw new Error(state.error);
    let reads = 0;
    const filter = Object.defineProperty([], "payer", {
      get() {
        reads++;
        return receipt.payer;
      },
    }) as SettlementQuery;
    expect(refQuery(state.state, filter)).toBeUndefined();
    expect(() => reconciler.query(filter)).toThrow("Invalid settlement query");
    expect(reads).toBe(0);
    compareState(reconciler, state.state);
  });

  test("snapshots stateful receipt and query fields once", () => {
    const reconciler = new SettlementReconciler(10, "eip155:2368");
    let receiptReads = 0;
    reconciler.record({
      txHash: "0xonce",
      payer: "0xPayerA",
      payTo: "0xPayTo",
      get amount() {
        receiptReads++;
        return receiptReads === 1 ? "500" : "-1";
      },
      get network() {
        return "eip155:2368";
      },
      get timestamp() {
        return 7;
      },
      success: true,
    });
    expect(receiptReads).toBe(1);
    expect(reconciler.getByTxHash("0xonce")?.amountAtomic).toBe(500n);
    expect(reconciler.getSummary().totalSettledAmount).toBe(500n);

    let queryReads = 0;
    const found = reconciler.query({
      get limit() {
        queryReads++;
        return queryReads === 1 ? 1 : -1;
      },
    });
    expect(queryReads).toBe(1);
    expect(found.map((r) => r.txHash)).toEqual(["0xonce"]);
  });

  test("returns defensive copies from every read path", () => {
    const reconciler = new SettlementReconciler();
    const source = makeReceipt({ txHash: "0xcope", amount: "100" });
    reconciler.record(source);
    source.amount = "999999";
    expect(reconciler.getByTxHash("0xcope")?.amountAtomic).toBe(100n);

    const byHash = reconciler.getByTxHash("0xcope")!;
    byHash.amount = "1";
    expect(reconciler.getByTxHash("0xcope")?.amount).toBe("100");

    const byPayer = reconciler.getByPayer("0xPayerA");
    byPayer[0]!.amount = "1";
    expect(reconciler.getByPayer("0xPayerA")[0]?.amount).toBe("100");

    const queried = reconciler.query();
    queried[0]!.amount = "1";
    expect(reconciler.query()[0]?.amount).toBe("100");
  });

  test("agrees with the model over deterministic mixed histories", () => {
    let operations = 0;
    let accepted = 0;
    let rejected = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const random = seededRandom(seed * 2246822519);
      const capacity = 2 + Math.floor(random() * 4);
      const constructorNetwork = random() < 0.5 ? "eip155:2368" : undefined;
      const reconciler = new SettlementReconciler(capacity, constructorNetwork);
      let state: RefState = {
        ordered: [],
        boundNetwork: constructorNetwork,
      };
      for (let step = 0; step < 120; step++) {
        const roll = random();
        if (roll < 0.05) {
          reconciler.clear();
          state = { ordered: [], boundNetwork: state.boundNetwork };
        } else if (roll < 0.55) {
          const candidate = makeReceipt({
            txHash: pick(random, TX_HASH_POOL) as string,
            payer: pick(random, PAYER_POOL) as string,
            payTo: pick(random, PAY_TO_POOL) as string,
            amount: pick(random, AMOUNT_POOL) as bigint | number | string,
            network: pick(random, NETWORK_POOL) as string,
            success: pick(random, SUCCESS_POOL) as boolean,
            timestamp: pick(random, TIMESTAMP_POOL) as number,
            ...(random() < 0.25
              ? { errorReason: pick(random, ERROR_POOL) as string }
              : {}),
          });
          const outcome = refRecord(
            state,
            capacity,
            constructorNetwork,
            candidate,
          );
          if (outcome.ok) {
            state = outcome.state;
            reconciler.record(candidate);
            accepted++;
          } else {
            expect(() => reconciler.record(candidate)).toThrow();
            rejected++;
          }
        } else if (roll < 0.75) {
          const filter: SettlementQuery = {
            ...(random() < 0.4
              ? { payer: pick(random, PAYER_POOL) as string }
              : {}),
            ...(random() < 0.3 ? { matchEmptyPayer: random() < 0.5 } : {}),
            ...(random() < 0.4
              ? { success: pick(random, SUCCESS_POOL) as boolean }
              : {}),
            ...(random() < 0.4
              ? { limit: pick(random, [-1, 0, 1, 2, 5, 1.5, NaN]) as number }
              : {}),
          };
          const expected = refQuery(state, filter);
          if (expected === undefined) {
            expect(() => reconciler.query(filter)).toThrow();
          } else {
            expect(reconciler.query(filter)).toEqual(expected);
          }
        } else if (roll < 0.85) {
          const hash = pick(random, TX_HASH_POOL) as string;
          expect(reconciler.getByTxHash(hash)).toEqual(
            refGetByTxHash(state, hash),
          );
        } else if (roll < 0.95) {
          const payer = pick(random, PAYER_POOL) as string;
          expect(reconciler.getByPayer(payer)).toEqual(
            refGetByPayer(state, payer),
          );
        } else {
          expect(reconciler.size()).toBe(state.ordered.length);
          expect(reconciler.getSummary()).toEqual(refSummary(state));
        }
        compareState(reconciler, state);
        operations++;
      }
    }
    expect(operations).toBe(480);
    expect(accepted + rejected).toBeGreaterThan(120);
    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  });
});
