import { expect, test } from "bun:test";
import { KITE_NETWORKS, parsePrice } from "../src/networks.js";

/**
 * Verifies that `parsePrice` rejects prices whose fractional digits exceed the
 * network's configured `decimals`, and rejects invalid `decimals` values
 * (NaN, negative, non-integer, or out of uint256 range).
 */
test("parsePrice rejects excess fractional digits and invalid decimals", () => {
  expect(() =>
    parsePrice("1.000000", { ...KITE_NETWORKS.mainnet, decimals: 2 }),
  ).toThrow(/fractional/i);
  expect(() =>
    parsePrice("1.5", { ...KITE_NETWORKS.mainnet, decimals: 0 }),
  ).toThrow(/fractional/i);

  for (const decimals of [Number.NaN, -1, 1.5, 78]) {
    expect(() =>
      parsePrice("1", { ...KITE_NETWORKS.mainnet, decimals }),
    ).toThrow(/decimals/i);
  }
});

/**
 * Verifies that `parsePrice` scales valid decimal inputs into exact integer
 * base-unit amounts and rejects results that would overflow uint256.
 */
test("parsePrice enforces uint256 bounds while preserving exact valid conversions", () => {
  expect(
    parsePrice("1.25", { ...KITE_NETWORKS.mainnet, decimals: 2 }).amount,
  ).toBe("125");
  expect(
    parsePrice("5", { ...KITE_NETWORKS.mainnet, decimals: 0 }).amount,
  ).toBe("5");
  expect(() =>
    parsePrice("2", { ...KITE_NETWORKS.mainnet, decimals: 77 }),
  ).toThrow(/uint256/i);
});
