import { describe, expect, test } from "bun:test";
import {
  isValidEvmAddress,
  validateSettlementPayload,
} from "../src/middleware/payload-validator.js";
import { tryParseAtomicAmount } from "../src/amount.js";

const UINT256_EXCLUSIVE = 1n << 256n;
const MAX_UINT256 = UINT256_EXCLUSIVE - 1n;
const payer = "0x" + "1".repeat(40);

/** Reference rule: an accepted settlement amount is a positive uint256 count of atomic units. */
function isPositiveAtomicAmount(amount: unknown): boolean {
  const parsed = tryParseAtomicAmount(amount);
  return parsed !== null && parsed > 0n;
}

function amountError(amount: unknown): string | undefined {
  const result = validateSettlementPayload({ payer, amount });
  return result.errors.find((error) => error.startsWith("Amount"));
}

describe("validateSettlementPayload atomic amounts", () => {
  test("accepts the atomic representations the receipt pipeline accepts", () => {
    expect(validateSettlementPayload({ payer, amount: 1 }).valid).toBe(true);
    expect(validateSettlementPayload({ payer, amount: 1_000_000 }).valid).toBe(
      true,
    );
    expect(
      validateSettlementPayload({ payer, amount: Number.MAX_SAFE_INTEGER })
        .valid,
    ).toBe(true);
    expect(validateSettlementPayload({ payer, amount: 10n }).valid).toBe(true);
    expect(
      validateSettlementPayload({ payer, amount: MAX_UINT256 }).valid,
    ).toBe(true);
    expect(validateSettlementPayload({ payer, amount: "10" }).valid).toBe(true);
    // Equivalent leading-zero literals stay valid, as in the receipt archive.
    expect(validateSettlementPayload({ payer, amount: "0010" }).valid).toBe(
      true,
    );
  });

  test("rejects fractional amounts that only look finite", () => {
    for (const amount of [0.5, 0.05, 1.5, 1e-7]) {
      const result = validateSettlementPayload({ payer, amount });
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBe(1);
      expect(result.errors[0]).toContain("positive atomic amount");
    }
  });

  test("rejects numbers that already lost precision", () => {
    for (const amount of [
      Number.MAX_SAFE_INTEGER + 2,
      1e21,
      -1,
      -0.5,
      0,
      0n,
      -1n,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
    ]) {
      expect(validateSettlementPayload({ payer, amount }).valid).toBe(false);
    }
  });

  test("rejects amounts outside the uint256 range", () => {
    expect(
      validateSettlementPayload({ payer, amount: UINT256_EXCLUSIVE }).valid,
    ).toBe(false);
    expect(validateSettlementPayload({ payer, amount: "0" }).valid).toBe(false);
    expect(validateSettlementPayload({ payer, amount: "-1" }).valid).toBe(
      false,
    );
    expect(validateSettlementPayload({ payer, amount: "1.5" }).valid).toBe(
      false,
    );
    expect(validateSettlementPayload({ payer, amount: "1e3" }).valid).toBe(
      false,
    );
    expect(validateSettlementPayload({ payer, amount: " 10" }).valid).toBe(
      false,
    );
    expect(validateSettlementPayload({ payer, amount: "" }).valid).toBe(false);
    expect(
      validateSettlementPayload({ payer, amount: UINT256_EXCLUSIVE.toString() })
        .valid,
    ).toBe(false);
  });

  test("rejects a missing or non-numeric amount with one amount error", () => {
    for (const amount of [undefined, null, {}, [], true, "abc"]) {
      expect(amountError(amount)).toContain("positive atomic amount");
    }
    expect(validateSettlementPayload({ payer, amount: 1 }).errors).toEqual([]);
  });

  test("agrees with the shared atomic-amount rule for every probe", () => {
    const probes: unknown[] = [
      0,
      1,
      42,
      0.5,
      1e-7,
      1e21,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      0n,
      1n,
      MAX_UINT256,
      UINT256_EXCLUSIVE,
      -1n,
      "0",
      "1",
      "0010",
      "1.5",
      "1e3",
      " 1",
      "1 ",
      "",
      MAX_UINT256.toString(),
      UINT256_EXCLUSIVE.toString(),
      undefined,
      null,
      {},
      [],
      true,
    ];
    for (const amount of probes) {
      expect(validateSettlementPayload({ payer, amount }).valid).toBe(
        isPositiveAtomicAmount(amount),
      );
    }
  });
});

describe("validateSettlementPayload envelopes", () => {
  test("rejects non-object payloads before reading fields", () => {
    for (const payload of [null, undefined, [], "body", 1]) {
      expect(validateSettlementPayload(payload)).toEqual({
        valid: false,
        errors: ["Request body must be a JSON object"],
      });
    }
  });

  test("keeps the existing payer rule", () => {
    expect(isValidEvmAddress(payer)).toBe(true);
    expect(validateSettlementPayload({ payer }).errors).toEqual([
      "Amount must be a positive atomic amount: a bigint, a decimal integer string, or a safe integer below 2^256",
    ]);
    expect(
      validateSettlementPayload({ payer: "0x1234", amount: 1 }).errors,
    ).toEqual(["Payer must be a valid 20-byte EVM hex address"]);
    expect(
      validateSettlementPayload({ payer: " " + payer + " ", amount: 1 }).valid,
    ).toBe(true);
    expect(
      validateSettlementPayload({ payer: "", amount: 1 }).errors.length,
    ).toBe(1);
  });

  test("reports payer and amount failures together", () => {
    const result = validateSettlementPayload({ payer: "nope", amount: 0.5 });
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBe(2);
  });
});
