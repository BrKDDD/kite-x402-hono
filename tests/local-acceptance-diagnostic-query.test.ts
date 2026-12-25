import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test.each([
  ["a replacement health request", false],
  ["an extra health request", true],
] as const)("local acceptance detects a query on %s", async (_case, extra) => {
  const original = globalThis.fetch;
  let altered = false;
  let healthStatus: number | undefined;
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (!altered && String(input).endsWith("/healthz")) {
      altered = true;
      const response = await original(`${input}?unexpected=1`, init);
      healthStatus = response.status;
      if (!extra) return response;
      await response.arrayBuffer();
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(altered).toBe(true);
    expect(healthStatus).toBe(200);
    expect(report.ok).toBe(false);
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "service:/healthz", ok: false },
    ]);
    expect(report.checks).toContainEqual({
      name: "wrong_network_rejected",
      ok: true,
    });
    expect(report.paymentCalls).toEqual({ verify: 0, upstream: 0, settle: 0 });
    expect(JSON.stringify(report)).not.toContain("unexpected=1");
  } finally {
    mock.mockRestore();
  }
});
