import { describe, expect, test } from "bun:test";
import {
  isValidEvmAddress,
  sanitizeString,
  validateSettlementPayload,
} from "../src/middleware/payload-validator.js";

/**
 * Independent implementation of the documented normalization and validation
 * contract. Uses code-point classification for JS whitespace and an explicit
 * hex table instead of the production regular expressions.
 */
const JS_LINE_TERMINATORS = new Set([0x000a, 0x000d, 0x2028, 0x2029]);
const JS_EXTRA_WHITESPACE = new Set([
  0x0009, 0x000b, 0x000c, 0x0020, 0x00a0, 0xfeff,
]);
const HEX_CODES = new Set([
  ...Array.from({ length: 10 }, (_, i) => 0x30 + i),
  ...Array.from({ length: 6 }, (_, i) => 0x41 + i),
  ...Array.from({ length: 6 }, (_, i) => 0x61 + i),
]);

function refIsWhitespace(codePoint: number): boolean {
  if (JS_LINE_TERMINATORS.has(codePoint) || JS_EXTRA_WHITESPACE.has(codePoint))
    return true;
  return /^\p{Zs}$/u.test(String.fromCodePoint(codePoint));
}

function refSanitize(input: unknown): string {
  if (typeof input !== "string") return "";
  const segments: Array<{ text: string; start: number; end: number }> = [];
  let offset = 0;
  for (const char of input) {
    const start = offset;
    const end = start + char.length;
    offset = end;
    if (char !== "\0") segments.push({ text: char, start, end });
  }
  let first = 0;
  while (
    first < segments.length &&
    refIsWhitespace(segments[first]!.text.codePointAt(0)!)
  )
    first++;
  let last = segments.length - 1;
  while (last >= first && refIsWhitespace(segments[last]!.text.codePointAt(0)!))
    last--;
  if (first > last) return "";
  return segments
    .slice(first, last + 1)
    .map((segment) => segment.text)
    .join("");
}

function refIsValidEvmAddress(address: unknown): boolean {
  if (typeof address !== "string") return false;
  if (address.length !== 42) return false;
  if (address.charCodeAt(0) !== 0x30 || address.charCodeAt(1) !== 0x78)
    return false;
  for (let i = 2; i < 42; i++) {
    if (!HEX_CODES.has(address.charCodeAt(i))) return false;
  }
  return true;
}

interface RefValidation {
  valid: boolean;
  errors: string[];
}

function refValidate(payload: unknown): RefValidation {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {
      valid: false,
      errors: ["Request body must be a JSON object"],
    };
  }
  const record = payload as Record<string, unknown>;
  const errors: string[] = [];
  const payer = refSanitize(record.payer);
  if (!payer || !refIsValidEvmAddress(payer))
    errors.push("Payer must be a valid 20-byte EVM hex address");
  const amount = record.amount;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0)
    errors.push("Amount must be a positive number");
  return { valid: errors.length === 0, errors };
}

const VALID_PAYER = "0x1234567890aBcDeF1234567890AbCdEf12345678";

describe("payload validator independent reference model", () => {
  test("sanitizeString agrees on NUL removal and JS whitespace trimming", () => {
    const samples: unknown[] = [
      "",
      "   ",
      "\0\0\0",
      " \0 \t\0\n ",
      "hello",
      "  hello  ",
      "\0h\0e\0l\0l\0o\0",
      "\u0009\u000b\u000c\u0020\u00a0\ufeff\u2028\u2029value\u2029\ufeff\u00a0",
      "\u200bvalue\u200b", // ZERO WIDTH SPACE is not JS whitespace
      "\u1680value\u2000\u200a\u202f\u205f\u3000", // Unicode Zs
      "a\u0000\u0020b",
      "🚀\0  ",
      "  \0🚀\0 ",
      "embedded\0NUL",
      0,
      1,
      false,
      true,
      null,
      undefined,
      {},
      [],
      ["x"],
      () => "x",
      Symbol("x"),
    ];
    for (const input of samples) {
      expect(sanitizeString(input)).toBe(refSanitize(input));
    }
  });

  test("isValidEvmAddress agrees on length, prefix and hex alphabet", () => {
    const samples = [
      VALID_PAYER,
      VALID_PAYER.toLowerCase(),
      VALID_PAYER.toUpperCase(),
      "0x" + "0".repeat(40),
      "0x" + "f".repeat(40),
      "0x" + "F".repeat(40),
      "0x" + "g".repeat(40),
      "0X" + "a".repeat(40),
      "0x" + "a".repeat(39),
      "0x" + "a".repeat(41),
      "0x" + "a".repeat(38) + "🚀",
      " " + VALID_PAYER,
      VALID_PAYER + "\0",
      "0x" + "Ａ".repeat(40), // fullwidth Latin A
      "0x" + "０".repeat(40), // fullwidth digit 0
      "0x" + "0".repeat(20) + " " + "0".repeat(20),
      "",
      "0x",
    ];
    for (const address of samples) {
      expect(isValidEvmAddress(address)).toBe(refIsValidEvmAddress(address));
    }
    // RegExp.test coerces non-strings; only primitive strings are addresses.
    const nonStrings: unknown[] = [
      null,
      undefined,
      42,
      false,
      {},
      [],
      VALID_PAYER as unknown as { toString(): string },
      () => VALID_PAYER,
      Symbol(VALID_PAYER),
    ];
    for (const address of nonStrings) {
      expect(isValidEvmAddress(address as string)).toBe(
        refIsValidEvmAddress(address),
      );
    }
  });

  test("non-object payloads are rejected with the exact envelope error", () => {
    const samples: unknown[] = [
      null,
      undefined,
      0,
      1,
      "",
      VALID_PAYER,
      false,
      true,
      [],
      [VALID_PAYER, 1],
      () => ({ payer: VALID_PAYER, amount: 1 }),
      Symbol("payload"),
    ];
    for (const payload of samples) {
      expect(validateSettlementPayload(payload)).toEqual(refValidate(payload));
    }
  });

  test("full payer x amount matrix matches error strings and ordering", () => {
    const payers: unknown[] = [
      VALID_PAYER,
      VALID_PAYER.toLowerCase(),
      VALID_PAYER.toUpperCase(),
      "\0 \t" + VALID_PAYER + "\n\0",
      "  " + VALID_PAYER + "\u00a0",
      VALID_PAYER.slice(0, -1),
      VALID_PAYER + "0",
      "0X" + "a".repeat(40),
      "0x" + "g".repeat(40),
      "0x" + "0".repeat(39) + "\0",
      "0x" + "0".repeat(39) + " ",
      "0x" + "0".repeat(40) + "🚀",
      "",
      "   ",
      "\0",
      null,
      undefined,
      123,
      {},
      ["0x" + "a".repeat(40)],
    ];
    const amounts: unknown[] = [
      1,
      0.0000001,
      Number.MIN_VALUE,
      Number.MAX_VALUE,
      1e18,
      0,
      -0,
      -1,
      -Number.MIN_VALUE,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      "1",
      "0",
      1n,
      true,
      false,
      null,
      undefined,
      { valueOf: () => 1 },
    ];
    for (const payer of payers) {
      for (const amount of amounts) {
        const payload = { payer, amount };
        expect(validateSettlementPayload(payload)).toEqual(
          refValidate(payload),
        );
      }
    }
  });

  test("inherited and accessor properties follow the same lookup contract", () => {
    let payerReads = 0;
    let amountReads = 0;
    const accessor = Object.create({ ignored: true }) as Record<
      string,
      unknown
    >;
    Object.defineProperty(accessor, "payer", {
      enumerable: true,
      get() {
        payerReads++;
        return " \0" + VALID_PAYER + "\t";
      },
    });
    Object.defineProperty(accessor, "amount", {
      enumerable: true,
      get() {
        amountReads++;
        return 2.5;
      },
    });
    const expected = refValidate(accessor);
    const beforePayer = payerReads;
    const beforeAmount = amountReads;
    expect(validateSettlementPayload(accessor)).toEqual(expected);
    expect(payerReads - beforePayer).toBe(1);
    // Amount is inspected three times (typeof, isFinite, positivity); the
    // sanitized payer is read exactly once before validation.
    expect(amountReads - beforeAmount).toBeGreaterThanOrEqual(1);

    const inheritedOnly = Object.create({
      payer: VALID_PAYER,
      amount: 3,
    }) as Record<string, unknown>;
    expect(validateSettlementPayload(inheritedOnly)).toEqual(
      refValidate(inheritedOnly),
    );
    expect(validateSettlementPayload(inheritedOnly).valid).toBe(true);

    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto["payer"] = VALID_PAYER;
    nullProto["amount"] = 1;
    expect(validateSettlementPayload(nullProto)).toEqual(
      refValidate(nullProto),
    );
    expect(validateSettlementPayload(nullProto).valid).toBe(true);
  });
});
