import { expect, spyOn, test } from "bun:test";
import {
  formatDeliveryReport,
  runDeliveryAcceptance,
} from "../src/delivery-acceptance.js";

test("upstream recovery fails when the initial response has the wrong status", async () => {
  const original = globalThis.fetch;
  let intercepted = false;
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input,
    init,
  ) => {
    const response = await original(input, init);
    if (!intercepted && response.status === 503) {
      intercepted = true;
      return new Response(response.body, {
        status: 502,
        headers: response.headers,
      });
    }
    return response;
  }) as typeof fetch);
  try {
    const report = await runDeliveryAcceptance();
    expect(intercepted).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.cleanupFailures).toEqual([]);
    expect(
      report.scenarios.find((entry) => entry.name === "upstream_failure"),
    ).toEqual({
      name: "upstream_failure",
      ok: false,
      status: 502,
      events: ["verify", "upstream"],
    });
    expect(
      report.retries.find((entry) => entry.name === "upstream_recovery"),
    ).toEqual({
      name: "upstream_recovery",
      ok: false,
      statuses: [502, 200, 200],
      events: ["verify", "upstream", "verify", "upstream", "settle"],
    });
    expect(formatDeliveryReport(report)).toContain(
      "FAIL upstream_recovery: 502 -> 200 -> 200",
    );
    expect(
      report.retries.filter((entry) => entry.ok).map((entry) => entry.name),
    ).toEqual(["cached_success", "refused_nonce"]);
  } finally {
    mock.mockRestore();
  }
});
