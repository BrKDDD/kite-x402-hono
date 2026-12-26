import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test("GET acceptance detects an added query even when the challenge matches", async () => {
  const original = globalThis.fetch;
  let attempts = 0;
  let challenge: Response | undefined;
  const mocked = spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (!String(input).endsWith("/v1/echo")) return original(input, init);
    attempts++;
    if (attempts === 1) {
      const response = await original(input, init);
      challenge = response.clone();
      return response;
    }
    if (attempts === 2 && challenge) {
      const altered = new URL(String(input));
      altered.searchParams.set("unexpected", "query-fixture");
      const response = await original(altered, init);
      await response.arrayBuffer();
      // Keep the challenge identical so only the observed request differs.
      return challenge;
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(attempts).toBe(3);
    expect(report.ok).toBe(false);
    expect(report.checks).toHaveLength(13);
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "wrong_amount_rejected", ok: false },
    ]);
    expect(report.paymentCalls).toEqual({ verify: 0, upstream: 0, settle: 0 });
    expect(JSON.stringify(report)).not.toContain("query-fixture");
  } finally {
    mocked.mockRestore();
  }
});
