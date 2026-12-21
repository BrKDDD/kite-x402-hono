import { expect, test } from "bun:test";
import { KITE_NETWORKS, parsePrice } from "../src/networks.js";

// Build the expected amount arithmetically from integer and fractional
// components. No decimal-string padding or floating-point conversion.
for (const [name, chain] of Object.entries(KITE_NETWORKS)) {
  test(`parsePrice preserves every supported fractional width on Kite ${name}`, () => {
    const unit = 10n ** BigInt(chain.decimals);
    for (let width = 1; width <= 6; width++) {
      const divisor = 10n ** BigInt(width);
      for (const numerator of [1n, divisor / 2n, divisor - 1n]) {
        const digits = String(numerator).padStart(width, "0");
        for (const whole of [0n, 1n, 9007199254740993n]) {
          const expected = whole * unit + (numerator * unit) / divisor;
          const price = ` $00${whole}.${digits} `;
          expect(parsePrice(price, chain)).toEqual({
            asset: chain.asset,
            amount: expected.toString(),
            extra: { name: chain.name, version: chain.version },
          });
        }
      }
    }
  });
}

test("the same micro-dollar quote uses different Kite token scales", () => {
  expect(parsePrice("0.000001", KITE_NETWORKS.mainnet).amount).toBe("1");
  expect(parsePrice("0.000001", KITE_NETWORKS.testnet).amount).toBe(
    "1000000000000",
  );
  // Extra token precision does not extend the six-place USD input format.
  expect(() => parsePrice("0.0000001", KITE_NETWORKS.testnet)).toThrow(
    /fractional/,
  );
});
