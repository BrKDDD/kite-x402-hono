import { expect, test } from "bun:test";
import { isValidEvmAddress, validateSettlementPayload } from "../src/index.js";

const lower = "0xabcdef0123456789abcdef0123456789abcdef01";
const upper = "0xABCDEF0123456789ABCDEF0123456789ABCDEF01";
const check = (value: unknown) => isValidEvmAddress(value as string);

test("accepts primitive 20-byte EVM addresses in either hex case", () => {
  expect(isValidEvmAddress(lower)).toBe(true);
  expect(isValidEvmAddress(upper)).toBe(true);
  expect(isValidEvmAddress("0x" + "0".repeat(40))).toBe(true);
});

test("rejects malformed address strings", () => {
  for (const value of [
    "",
    "0x",
    lower.slice(1),
    "0X" + lower.slice(2),
    lower + "0",
    "0x" + "g".repeat(40),
    " " + lower,
    lower + "\n",
  ]) {
    expect(isValidEvmAddress(value)).toBe(false);
  }
});

test("rejects missing and non-coercible runtime values", () => {
  expect(isValidEvmAddress(undefined as unknown as string)).toBe(false);
  for (const value of [null, 0, 123, 1n, true, Symbol("address"), [], {}]) {
    expect(check(value)).toBe(false);
  }
});

test("rejects non-string values that stringify to an address", () => {
  for (const value of [
    [lower],
    new String(lower),
    { toString: () => lower },
    { [Symbol.toPrimitive]: () => upper },
  ]) {
    expect(check(value)).toBe(false);
  }
});

test("does not invoke caller-supplied string conversion", () => {
  let calls = 0;
  const value = {
    toString() {
      calls++;
      throw new Error("conversion failed");
    },
  };
  let result: boolean | undefined;
  expect(() => {
    result = check(value);
  }).not.toThrow();
  expect(result).toBe(false);
  expect(calls).toBe(0);
});

test("preserves settlement payload validation", () => {
  expect(
    validateSettlementPayload({ payer: " " + lower + " ", amount: 1 }),
  ).toEqual({
    valid: true,
    errors: [],
  });
  expect(validateSettlementPayload({ payer: [lower], amount: 1 })).toEqual({
    valid: false,
    errors: ["Payer must be a valid 20-byte EVM hex address"],
  });
});
