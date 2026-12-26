import { expect, test } from "bun:test";
import { KITE_NETWORKS } from "../src/networks.js";
import { probeService } from "../src/service-probe.js";

const chain = KITE_NETWORKS.testnet;

async function probeWithReadinessPrice(
  price?: string,
  checkPriceConsistency = true,
) {
  return probeService(
    {
      origin: "https://gateway.example",
      expectedNetwork: "testnet",
      checkPriceConsistency,
    },
    async (url) => {
      const path = new URL(url).pathname;
      if (path === "/.well-known/x402") {
        return Response.json({
          network: chain.network,
          x402Version: 2,
          scheme: "exact",
          asset: { address: chain.asset, decimals: chain.decimals },
          pricing: {
            usd: "$0.002",
            atomicAmount: "2000000000000000",
            payTo: "0x0000000000000000000000000000000000000001",
          },
        });
      }
      return Response.json({
        ok: true,
        network: chain.network,
        asset: chain.symbol,
        price: path === "/healthz" ? "0.002000" : price,
      });
    },
  );
}

test("a stale readiness price fails diagnostics even when all endpoints return 200", async () => {
  const report = await probeWithReadinessPrice("$0.001");

  expect(report.ok).toBe(false);
  expect(report.checks).toEqual([
    { path: "/healthz", ok: true, code: "ok", status: 200 },
    { path: "/readyz", ok: false, code: "invalid_response", status: 200 },
    { path: "/.well-known/x402", ok: true, code: "ok", status: 200 },
  ]);
  expect(JSON.stringify(report)).not.toContain("$0.001");
});

test("equivalent and omitted readiness prices retain passing diagnostics", async () => {
  expect((await probeWithReadinessPrice("$0.002")).ok).toBe(true);
  expect((await probeWithReadinessPrice()).ok).toBe(true);
});

test("the ordinary endpoint verdicts are available without a price comparison", async () => {
  expect((await probeWithReadinessPrice("$0.001", false)).ok).toBe(true);
});

test("a malformed advertised price fails only the affected endpoint", async () => {
  const report = await probeWithReadinessPrice("unknown price");
  expect(report.ok).toBe(false);
  expect(report.checks.filter((check) => !check.ok)).toEqual([
    { path: "/readyz", ok: false, code: "invalid_response", status: 200 },
  ]);
});
