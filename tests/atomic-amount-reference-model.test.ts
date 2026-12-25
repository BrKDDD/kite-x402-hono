import { describe, expect, test } from "bun:test";
import { tryParseAtomicAmount } from "../src/amount.js";

/**
 * Independent reference model for the package-wide atomic-amount contract.
 *
 * The model never calls the production parser to derive an expected value.
 * It re-derives every rule from the documented contract in `src/amount.ts`:
 *
 *   - bigint: a non-negative integer below 2^256 (the uint256 domain).
 *   - number: an integer that has not lost precision (<= 2^53 - 1) and is
 *     non-negative. `-0` canonicalises to `0n`.
 *   - string: an ASCII decimal integer string, at most 256 code units long,
 *     whose value is below 2^256. Leading zeros are allowed.
 *   - anything else: not representable, so it maps to null.
 *
 * Each rule is implemented on a different path from production on purpose:
 *   - production uses `Number.isSafeInteger`; here the safe bound is a literal
 *     derived independently from 2^53 - 1, combined with `Number.isInteger`;
 *   - production uses the `^\d+$` regular expression; here digits are checked
 *     one UTF-16 code unit at a time;
 *   - production names `MAX_DIGITS`; here the documented cost bound is a
 *     literal `256`;
 *   - the uint256 bound is a protocol constant, so both derive it as 1n << 256n.
 *
 * A second derivation matters because this is the single rule shared by both
 * `ReceiptMemoryCache` and `SettlementReconciler`. If it drifts, a settled
 * payment can be recorded as successful and then skipped during aggregation,
 * silently contributing nothing to a reported total.
 */

const UINT256_EXCLUSIVE = 1n << 256n;
const MAX_UINT256 = UINT256_EXCLUSIVE - 1n;
/** 2^53 - 1, written out rather than read from Number.MAX_SAFE_INTEGER. */
const MAX_SAFE_LITERAL = 9_007_199_254_740_991;
/** The documented cost bound on accepted decimal strings. */
const MAX_DECIMAL_CODE_UNITS = 256;

/** Independent ASCII-decimal check: one code unit at a time, no regex. */
function referenceIsAsciiDecimal(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x30 || code > 0x39) return false;
  }
  return true;
}

/** Independent re-derivation of the representability decision. */
function referenceParse(amount: unknown): bigint | null {
  if (typeof amount === "bigint") {
    return amount >= 0n && amount < UINT256_EXCLUSIVE ? amount : null;
  }
  if (typeof amount === "number") {
    if (!Number.isInteger(amount)) return null;
    // A negative integer is out of range; a positive one past the safe bound
    // has already lost the precision needed to read it as atomic units.
    if (amount < 0 || amount > MAX_SAFE_LITERAL) return null;
    return BigInt(amount);
  }
  if (typeof amount === "string") {
    if (amount.length > MAX_DECIMAL_CODE_UNITS) return null;
    if (!referenceIsAsciiDecimal(amount)) return null;
    const value = BigInt(amount);
    return value < UINT256_EXCLUSIVE ? value : null;
  }
  return null;
}

function formatOutcome(value: bigint | null): string {
  return value === null ? "null" : `${value.toString()}n`;
}

/** Stable, printable label so a failing cross-check identifies its case. */
function label(value: unknown): string {
  if (typeof value === "bigint") return `${value.toString()}n`;
  if (typeof value === "number") {
    return Object.is(value, -0) ? "-0" : String(value);
  }
  if (typeof value === "string") {
    const shown =
      value.length > 48 ? `${value.slice(0, 48)}…(${value.length})` : value;
    return JSON.stringify(shown);
  }
  if (typeof value === "symbol") return value.toString();
  return String(value);
}

/** Typed boundary matrix: every branch, both sides of every documented limit. */
function candidateValues(): unknown[] {
  const bigints: bigint[] = [];
  for (const exponent of [0, 1, 8, 53, 64, 128, 255, 256]) {
    const base = 1n << BigInt(exponent);
    bigints.push(base - 1n, base, base + 1n);
  }
  bigints.push(0n, -1n, MAX_UINT256, UINT256_EXCLUSIVE, -MAX_UINT256);

  const numbers: number[] = [
    0,
    -0,
    1,
    -1,
    0.05,
    1.5,
    -0.5,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 1,
    -(Number.MAX_SAFE_INTEGER + 1),
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    9_007_199_254_740_990,
    9_007_199_254_740_992, // 2^53, one past the safe bound
    1e6,
    1e20,
  ];

  const strings: string[] = [
    "",
    "0",
    "1",
    "7",
    "007",
    "1_000",
    "1000",
    MAX_UINT256.toString(),
    UINT256_EXCLUSIVE.toString(),
    "1" + "0".repeat(78), // above 2^256
    "0".repeat(MAX_DECIMAL_CODE_UNITS), // 256 zeros: accepted as 0n
    "0".repeat(MAX_DECIMAL_CODE_UNITS) + "1", // 257 units: over the bound
    "0".repeat(300) + "1",
    "0".repeat(250) + "1000", // long but padded below the bound
    "1.5",
    "1e6",
    "-1",
    "+1",
    "0x10",
    " 1",
    "1 ",
    "1\n",
    String.fromCharCode(0) + "1",
    "\t1",
    "１２", // full-width digits are not ASCII decimals
    "١٢", // Arabic-Indic digits are not ASCII decimals
  ];

  const others: unknown[] = [
    null,
    undefined,
    true,
    false,
    {},
    [],
    Symbol("amount"),
    () => 1,
    new Number(1),
  ];

  return [...bigints, ...numbers, ...strings, ...others];
}

describe("tryParseAtomicAmount — independent reference model", () => {
  test("agrees with the independent model across the typed boundary matrix", () => {
    const cases = candidateValues();
    let accepted = 0;
    let rejected = 0;

    for (const [index, value] of cases.entries()) {
      const caseLabel = `${index}:${label(value)}`;
      const actual = tryParseAtomicAmount(value);
      const expected = referenceParse(value);

      expect({
        case: caseLabel,
        outcome: formatOutcome(actual),
      }).toEqual({
        case: caseLabel,
        outcome: formatOutcome(expected),
      });

      if (expected === null) rejected++;
      else accepted++;
    }

    // Guard against a vacuous matrix: the corpus must exercise both branches.
    expect(accepted).toBeGreaterThan(20);
    expect(rejected).toBeGreaterThan(20);
  });

  test("pins the inputs that historically caused silently dropped settlements", () => {
    // BigInt(0.05) throws and the throw used to be swallowed; a number just
    // past MAX_SAFE_INTEGER has already lost precision; 2^256 overflows the
    // type. Each was once recorded as a successful settlement and then
    // skipped during aggregation, so the reported total was silently short.
    const dangerous: unknown[] = [
      0.05,
      1.5,
      -0.5,
      Number.MAX_SAFE_INTEGER + 1,
      1n << 256n,
      -1n,
      "1.5",
      "1e6",
      "+1",
      "",
      UINT256_EXCLUSIVE.toString(),
    ];

    for (const [index, value] of dangerous.entries()) {
      const caseLabel = `${index}:${label(value)}`;
      expect({
        case: caseLabel,
        outcome: formatOutcome(tryParseAtomicAmount(value)),
      }).toEqual({
        case: caseLabel,
        outcome: "null",
      });
      expect(referenceParse(value)).toBeNull();
    }
  });

  test("converges equivalent representations onto one canonical bigint", () => {
    const amounts: bigint[] = [
      0n,
      1n,
      7n,
      1_000n,
      BigInt(Number.MAX_SAFE_INTEGER),
      MAX_UINT256,
    ];

    for (const amount of amounts) {
      const fromBigint = tryParseAtomicAmount(amount);
      expect(fromBigint).toBe(amount);
      expect(fromBigint).toBe(referenceParse(amount));

      if (amount <= BigInt(MAX_SAFE_LITERAL)) {
        expect(tryParseAtomicAmount(Number(amount))).toBe(amount);
        expect(referenceParse(Number(amount))).toBe(amount);
      }

      const decimal = amount.toString();
      expect(tryParseAtomicAmount(decimal)).toBe(amount);
      expect(referenceParse(decimal)).toBe(amount);

      const padded = "0".repeat(10) + decimal;
      expect(padded.length).toBeLessThanOrEqual(MAX_DECIMAL_CODE_UNITS);
      expect(tryParseAtomicAmount(padded)).toBe(amount);
      expect(referenceParse(padded)).toBe(amount);
    }
  });

  test("round-trips every accepted value through its canonical decimal form", () => {
    let roundTrips = 0;
    for (const value of candidateValues()) {
      const parsed = tryParseAtomicAmount(value);
      if (parsed === null) continue;

      const canonical = parsed.toString();
      expect(tryParseAtomicAmount(canonical)).toBe(parsed);
      expect(referenceParse(canonical)).toBe(parsed);
      // Canonicalising twice is idempotent.
      expect(tryParseAtomicAmount(tryParseAtomicAmount(canonical))).toBe(
        parsed,
      );
      roundTrips++;
    }
    expect(roundTrips).toBeGreaterThan(20);
  });

  test("keeps the safe-integer and uint256 neighborhoods aligned bit by bit", () => {
    for (const exponent of [0, 1, 8, 53, 64, 127, 255, 256]) {
      const base = 1n << BigInt(exponent);
      for (const delta of [-2n, -1n, 0n, 1n, 2n]) {
        const candidate = base + delta;

        // bigint form is always probeable, including negative candidates.
        expect(formatOutcome(tryParseAtomicAmount(candidate))).toBe(
          formatOutcome(referenceParse(candidate)),
        );

        // number form is only meaningful within the safe-integer domain.
        if (candidate >= 0n && candidate <= BigInt(MAX_SAFE_LITERAL)) {
          const asNumber = Number(candidate);
          expect(formatOutcome(tryParseAtomicAmount(asNumber))).toBe(
            formatOutcome(referenceParse(asNumber)),
          );
        }

        // string form covers both the decimal value and the sign rejection.
        const asString =
          candidate >= 0n
            ? candidate.toString()
            : `-${(-candidate).toString()}`;
        expect(formatOutcome(tryParseAtomicAmount(asString))).toBe(
          formatOutcome(referenceParse(asString)),
        );
      }
    }
  });
});
