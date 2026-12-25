import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";

test("a Fetch network-error response produces an unreachable diagnostic without an HTTP status", async () => {
  const report = await probeService(
    { origin: "https://gateway.example", expectedNetwork: "testnet" },
    async (url) => {
      switch (new URL(url).pathname) {
        case "/healthz":
          return Response.json({
            ok: true,
            network: "eip155:2368",
            asset: "pieUSD",
          });
        case "/readyz":
          return Response.error();
        default:
          return new Response(null, { status: 404 });
      }
    },
  );

  expect(report.ok).toBe(false);
  expect(report.checks).toEqual([
    { path: "/healthz", ok: true, code: "ok", status: 200 },
    { path: "/readyz", ok: false, code: "unreachable" },
    { path: "/.well-known/x402", ok: false, code: "http_error", status: 404 },
  ]);
});
