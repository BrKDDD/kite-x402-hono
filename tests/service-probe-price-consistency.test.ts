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

for (const network of ["mainnet", "testnet"] as const) {
  test(`price consistency detects one micro-dollar of drift beyond Number precision on ${network}`, async () => {
    const asset = KITE_NETWORKS[network];
    // These distinct quotes round to the same JavaScript Number.
    const price = "9007199254740993.000001";
    const stale = "9007199254740993.000002";
    const atomicAmount =
      network === "mainnet"
        ? "9007199254740993000001"
        : "9007199254740993000001000000000000";
    for (const stalePath of ["/healthz", "/readyz"]) {
      const report = await probeService(
        {
          origin: "https://gateway.example",
          expectedNetwork: network,
          checkPriceConsistency: true,
        },
        async (url) => {
          const path = new URL(url).pathname;
          if (path === "/.well-known/x402") {
            return Response.json({
              network: asset.network,
              x402Version: 2,
              scheme: "exact",
              asset: { address: asset.asset, decimals: asset.decimals },
              pricing: {
                atomicAmount,
                payTo: "0x0000000000000000000000000000000000000001",
              },
            });
          }
          return Response.json({
            ok: true,
            network: asset.network,
            asset: asset.symbol,
            price: path === stalePath ? stale : price,
          });
        },
      );
      expect(report.ok).toBe(false);
      expect(report.checks.filter((check) => !check.ok)).toEqual([
        { path: stalePath, ok: false, code: "invalid_response", status: 200 },
      ]);
    }
  });
}

test("invalid discovery cannot turn healthy endpoints into price mismatches", async () => {
  const report = await probeService(
    {
      origin: "https://gateway.example",
      expectedNetwork: "testnet",
      checkPriceConsistency: true,
    },
    async (url) => {
      const path = new URL(url).pathname;
      if (path === "/.well-known/x402") {
        // Plausible atomic price but contradictory USD metadata.
        return Response.json({
          network: chain.network,
          x402Version: 2,
          scheme: "exact",
          asset: { address: chain.asset, decimals: chain.decimals },
          pricing: {
            usd: "$0.001",
            atomicAmount: "2000000000000000",
            payTo: "0x0000000000000000000000000000000000000001",
          },
        });
      }
      return Response.json({
        ok: true,
        network: chain.network,
        asset: chain.symbol,
        price: "$0.001",
      });
    },
  );
  expect(report.ok).toBe(false);
  expect(report.checks).toEqual([
    { path: "/healthz", ok: true, code: "ok", status: 200 },
    { path: "/readyz", ok: true, code: "ok", status: 200 },
    {
      path: "/.well-known/x402",
      ok: false,
      code: "invalid_response",
      status: 200,
    },
  ]);
});

test("price comparison preserves readiness failures alongside a stale health quote", async () => {
  const report = await probeService(
    {
      origin: "https://gateway.example",
      expectedNetwork: "testnet",
      checkPriceConsistency: true,
    },
    async (url) => {
      const path = new URL(url).pathname;
      if (path === "/readyz")
        return Response.json(
          { ok: false, error: "maintenance_mode", price: "unavailable" },
          { status: 503 },
        );
      if (path === "/healthz")
        return Response.json({
          ok: true,
          network: chain.network,
          asset: chain.symbol,
          price: "$0.003",
        });
      return Response.json({
        network: chain.network,
        x402Version: 2,
        scheme: "exact",
        asset: { address: chain.asset, decimals: chain.decimals },
        pricing: {
          atomicAmount: "2000000000000000",
          payTo: "0x0000000000000000000000000000000000000001",
        },
      });
    },
  );
  expect(report.checks).toEqual([
    { path: "/healthz", ok: false, code: "invalid_response", status: 200 },
    { path: "/readyz", ok: false, code: "maintenance_mode", status: 503 },
    { path: "/.well-known/x402", ok: true, code: "ok", status: 200 },
  ]);
});
