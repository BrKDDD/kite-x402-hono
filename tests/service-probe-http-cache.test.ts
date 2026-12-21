import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";
import { harness } from "./helpers.js";

test("service diagnostics revalidate a cached healthy readiness response", async () => {
  const { app } = harness();
  const observed = new Map<string, string[][]>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      const directives = (request.headers.get("cache-control") ?? "")
        .split(",")
        .map((directive) => directive.trim().toLowerCase());
      observed.set(path, [...(observed.get(path) ?? []), directives]);
      if (path !== "/readyz") return app.fetch(request);

      // Model an intermediary with a previously cached successful probe.
      if (!directives.includes("no-cache")) {
        return Response.json({
          ok: true,
          network: "eip155:2368",
          asset: "pieUSD",
        });
      }
      return Response.json(
        { ok: false, error: "maintenance_mode" },
        { status: 503 },
      );
    },
  });
  try {
    const report = await probeService({
      origin: server.url.origin,
      expectedNetwork: "testnet",
    });
    expect(report.ok).toBe(false);
    expect(report.checks).toEqual([
      { path: "/healthz", ok: true, code: "ok", status: 200 },
      { path: "/readyz", ok: false, code: "maintenance_mode", status: 503 },
      { path: "/.well-known/x402", ok: true, code: "ok", status: 200 },
    ]);
    for (const path of ["/healthz", "/readyz", "/.well-known/x402"]) {
      expect(observed.get(path)).toEqual([["no-cache", "no-store"]]);
    }
  } finally {
    await server.stop(true);
  }
});
