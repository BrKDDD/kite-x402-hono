import { expect, spyOn, test } from "bun:test";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";

test("delivery acceptance rejects a replay marker on the first successful delivery", async () => {
  const realFetch = globalThis.fetch;
  let intercepted = false;
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input,
    init,
  ) => {
    const response = await realFetch(input, init);
    if (intercepted || response.status !== 200) return response;

    // Only alter the fresh response. The real cached retry stays intact.
    intercepted = true;
    const headers = new Headers(response.headers);
    headers.set("idempotent-replayed", "true");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }) as typeof fetch);
  try {
    const report = await runDeliveryAcceptance();
    expect(intercepted).toBe(true);
    expect(report.scenarios.find((s) => s.name === "success")).toEqual({
      name: "success",
      ok: false,
      status: 200,
      events: ["verify", "upstream", "settle"],
    });
    expect(report.retries.find((r) => r.name === "cached_success")).toEqual({
      name: "cached_success",
      ok: true,
      statuses: [200, 200],
      events: ["verify", "upstream", "settle"],
    });
    expect(report.scenarios.filter((s) => !s.ok).map((s) => s.name)).toEqual([
      "success",
    ]);
    expect(report.cleanupFailures).toEqual([]);
    expect(report.ok).toBe(false);
  } finally {
    mock.mockRestore();
  }
});
