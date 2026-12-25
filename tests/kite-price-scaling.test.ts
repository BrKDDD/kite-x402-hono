import { expect, test } from "bun:test";
import { KITE_NETWORKS, parsePrice } from "../src/networks.js";

/**
 * Verifies that `parsePrice` converts USD-denominated strings into the correct
 * smallest-unit amount for every supported Kite network.
 *
 * Expected amounts are built arithmetically from integer and fractional
 * components. This avoids decimal-string padding or floating-point conversion,
 * so the assertions remain exact even for large whole-dollar values.
 */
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

/**
 * Confirms that the same USD quote is scaled by each network's token decimals:
 * mainnet's 6-decimal asset yields 1 smallest unit for $0.000001, while
 * testnet's 18-decimal asset yields 1000000000000.
 *
 * The USD input format itself remains limited to six fractional places, even
 * when the underlying token supports more precision.
 */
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
