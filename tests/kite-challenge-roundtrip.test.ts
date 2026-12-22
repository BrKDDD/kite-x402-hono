import { expect, test } from "bun:test";
import { checkPaymentChallenge } from "../src/index.js";
import { harness, PAY_TO } from "./helpers.js";

// Pin the wire amounts independently of parsePrice and the network registry.
// One USD micro-unit has different atomic representations on the two chains.
for (const [name, chainId, atomic, otherAtomic] of [
  ["mainnet", "2366", "1", "1000000000000"],
  ["testnet", "2368", "1000000000000", "1"],
] as const) {
  test(`Kite ${name} aliases issue equivalent SDK challenges and reject the other token scale`, async () => {
    for (const alias of [name, chainId, `eip155:${chainId}`]) {
      const { app, events } = harness({
        env: { KITE_NETWORK: alias, PRICE_USD: "0.000001" },
      });
      const inspect = (expectedAmount: string) =>
        checkPaymentChallenge(
          {
            url: "https://gateway.example/v1/echo",
            expectedNetwork: name,
            expectedAmount,
            expectedPayTo: PAY_TO,
          },
          async (url, init) => app.fetch(new Request(url, init)),
        );
      expect(await inspect(atomic)).toMatchObject({
        ok: true,
        status: 402,
        matchedIndex: 0,
      });
      expect(await inspect(otherAtomic)).toMatchObject({
        ok: false,
        status: 402,
        code: "amount_mismatch",
      });
      expect(events).toEqual([]);
    }
  });
}
