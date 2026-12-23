import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test("local acceptance detects an extra GET even when both challenges match", async () => {
  const original = globalThis.fetch;
  let duplicateStatus: number | undefined;
  const mocked = spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (
      duplicateStatus === undefined &&
      url.hostname === "127.0.0.1" &&
      url.pathname === "/v1/echo"
    ) {
      const duplicate = await original(input, init);
      duplicateStatus = duplicate.status;
      await duplicate.body?.cancel();
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(duplicateStatus).toBe(402);
    expect(report.ok).toBe(false);
    expect(report.checks).toHaveLength(13);
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "unpaid_challenge_matches", ok: false },
    ]);
    expect(report.paymentCalls).toEqual({
      verify: 0,
      upstream: 0,
      settle: 0,
    });
  } finally {
    mocked.mockRestore();
  }
});
