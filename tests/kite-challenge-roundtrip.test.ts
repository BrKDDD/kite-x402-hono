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

// Equal atomic amounts alone cannot identify the intended network.
// Mainnet 1,000,000 USD and testnet 0.000001 USD both encode 10^12 units.
test("equal atomic quotes from opposite Kite networks remain distinguishable on GET and POST", async () => {
  const gateways = [
    { network: "mainnet", price: "1000000", other: "testnet" },
    { network: "testnet", price: "0.000001", other: "mainnet" },
  ];
  for (const { network, price, other } of gateways) {
    const { app, events } = harness({
      env: { KITE_NETWORK: network, PRICE_USD: price },
    });
    for (const method of ["GET", "POST"] as const) {
      const inspect = (expectedNetwork: string) =>
        checkPaymentChallenge(
          {
            url: "https://gateway.example/v1/echo",
            method,
            ...(method === "POST" ? { jsonBody: '{"message":"Kite"}' } : {}),
            expectedAmount: "1000000000000",
            expectedNetwork,
            expectedPayTo: PAY_TO,
          },
          async (url, init) => app.fetch(new Request(url, init)),
        );
      expect(await inspect(network)).toMatchObject({ ok: true, status: 402 });
      expect(await inspect(other)).toMatchObject({
        ok: false,
        status: 402,
        code: "network_mismatch",
      });
    }
    expect(events).toEqual([]);
  }
});

// Two deployments can advertise the same route, chain and price during a
// recipient rotation. Challenge state must stay local to each app instance.
test("interleaved SDK challenges isolate old and new recipients during rotation", async () => {
  const next = "0x" + "ab".repeat(20);
  const previous = harness();
  const replacement = harness({ env: { PAY_TO: next } });
  const inspect = (gateway: typeof previous, expectedPayTo: string) =>
    checkPaymentChallenge(
      {
        url: "https://gateway.example/v1/echo",
        expectedNetwork: "testnet",
        expectedAmount: "1000000000000000",
        expectedPayTo,
      },
      async (url, init) => gateway.app.fetch(new Request(url, init)),
    );

  const results = await Promise.all([
    inspect(previous, PAY_TO),
    inspect(replacement, PAY_TO),
    inspect(previous, next),
    inspect(replacement, "0x" + "AB".repeat(20)),
  ]);
  expect(results.map((result) => result.code)).toEqual([
    "ok",
    "recipient_mismatch",
    "recipient_mismatch",
    "ok",
  ]);
  for (const result of results) expect(result.status).toBe(402);
  expect(previous.events).toEqual([]);
  expect(replacement.events).toEqual([]);
});
