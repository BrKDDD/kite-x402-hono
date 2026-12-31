import { expect, test } from "bun:test";
import { KITE_NETWORKS } from "../src/networks.js";
import { probeService } from "../src/service-probe.js";

const chain = KITE_NETWORKS.testnet;

test.each([
  [KITE_NETWORKS.mainnet.symbol, "asset_mismatch"],
  [chain.symbol, "ok"],
  [undefined, "ok"],
] as const)("checks the discovery asset symbol %s", async (symbol, code) => {
  const report = await probeService(
    { origin: "https://gateway.example", expectedNetwork: "testnet" },
    async (url) => {
      if (new URL(url).pathname !== "/.well-known/x402") {
        return Response.json({
          ok: true,
          network: chain.network,
          asset: chain.symbol,
        });
      }
      return Response.json({
        network: chain.network,
        x402Version: 2,
        scheme: "exact",
        asset: { address: chain.asset, decimals: chain.decimals, symbol },
        pricing: {
          atomicAmount: "1000000000000000",
          payTo: "0x0000000000000000000000000000000000000001",
        },
      });
    },
  );

  expect(report.checks.map((check) => check.code)).toEqual(["ok", "ok", code]);
  expect(report.ok).toBe(code === "ok");
});
