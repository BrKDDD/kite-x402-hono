import { expect, spyOn, test } from "bun:test";
import * as gateway from "../src/app.js";
import { runLocalAcceptance } from "../src/local-acceptance.js";
import { KITE_NETWORKS } from "../src/networks.js";

test("local acceptance rejects readiness success without a capability lookup", async () => {
  const createApp = gateway.createApp;
  let substituted = false;
  const mock = spyOn(gateway, "createApp").mockImplementation(
    (config, deps) => {
      const app = createApp(config, deps);
      const fetch = app.fetch.bind(app);
      app.fetch = (request, env, context) => {
        if (!substituted && new URL(request.url).pathname === "/readyz") {
          substituted = true;
          return Response.json({
            ok: true,
            network: KITE_NETWORKS.testnet.network,
            asset: KITE_NETWORKS.testnet.symbol,
            price: "$0.001",
          });
        }
        return fetch(request, env, context);
      };
      return app;
    },
  );
  try {
    const report = await runLocalAcceptance();
    expect(substituted).toBe(true);
    expect(report.checks).toHaveLength(13);
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "service:/readyz", ok: false },
    ]);
    expect(report.ok).toBe(false);
    expect(report.paymentCalls).toEqual({ verify: 0, upstream: 0, settle: 0 });
  } finally {
    mock.mockRestore();
  }
});
