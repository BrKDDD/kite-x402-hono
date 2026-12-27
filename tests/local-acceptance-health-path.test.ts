import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test("local acceptance detects a health request sent to readiness instead", async () => {
  const original = globalThis.fetch;
  let rerouted = false;
  const mock = spyOn(globalThis, "fetch").mockImplementation(((
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    // Alter only the first probe. The wrong-network control still visits health.
    if (!rerouted && url.pathname === "/healthz") {
      rerouted = true;
      url.pathname = "/readyz";
      return original(url.href, init);
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(rerouted).toBe(true);
    expect(report.checks).toContainEqual({
      name: "wrong_network_rejected",
      ok: true,
    });
    // The reroute skips health and sends a second GET to readiness.
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "service:/healthz", ok: false },
      { name: "service:/readyz", ok: false },
    ]);
    expect(report.ok).toBe(false);
    expect(report.paymentCalls).toEqual({ verify: 0, upstream: 0, settle: 0 });
  } finally {
    mock.mockRestore();
  }
});
