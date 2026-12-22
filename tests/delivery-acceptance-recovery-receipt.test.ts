import { expect, spyOn, test } from "bun:test";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";

test("recovery rejects matching truncated receipt headers while retaining replay evidence", async () => {
  const realFetch = globalThis.fetch;
  let recoveryUrl: string | undefined;
  const intercepted: (string | null)[] = [];
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input,
    init,
  ) => {
    const response = await realFetch(input, init);
    const url = String(input);
    if (response.status === 503) recoveryUrl = url;
    if (url !== recoveryUrl || response.status !== 200) return response;

    const headers = new Headers(response.headers);
    const receipt = headers.get("payment-response");
    if (!receipt) return response;
    intercepted.push(headers.get("idempotent-replayed"));
    // Keep the same nonempty prefix on both responses, too short for JSON.
    headers.set("payment-response", receipt.slice(0, 4));
    return new Response(response.body, { status: response.status, headers });
  }) as typeof fetch);
  try {
    const report = await runDeliveryAcceptance();
    expect(intercepted).toEqual([null, "true"]);
    expect(report.retries.find((r) => r.name === "upstream_recovery")).toEqual({
      name: "upstream_recovery",
      ok: false,
      statuses: [503, 200, 200],
      events: ["verify", "upstream", "verify", "upstream", "settle"],
    });
    expect(report.scenarios.filter((s) => !s.ok)).toEqual([
      {
        name: "upstream_failure",
        ok: false,
        status: 503,
        events: ["verify", "upstream"],
      },
    ]);
    expect(report.retries.filter((r) => r.ok).map((r) => r.name)).toEqual([
      "cached_success",
      "refused_nonce",
    ]);
    expect(report.cleanupFailures).toEqual([]);
    expect(report.ok).toBe(false);
  } finally {
    mock.mockRestore();
  }
});
