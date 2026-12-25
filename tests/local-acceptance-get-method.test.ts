import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test("local acceptance detects POST substituted for the default GET challenge", async () => {
  const original = globalThis.fetch;
  let substituted = false;
  let observedMethod: string | undefined;
  let initialMethod: string | undefined;
  const mocked = spyOn(globalThis, "fetch").mockImplementation(((
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (String(input).endsWith("/v1/echo")) {
      const method = (init?.method ?? "GET").toUpperCase();
      if (!substituted) {
        initialMethod = method;
      }
      if (!substituted && method === "GET") {
        substituted = true;
        observedMethod = "POST";
        return original(input, { ...init, method: "POST" });
      }
      if (substituted && observedMethod === undefined) {
        observedMethod = method;
      }
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(substituted).toBe(true);
    expect(initialMethod).toBe("GET");
    expect(observedMethod).toBe("POST");
    expect(report.ok).toBe(false);
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "unpaid_challenge_matches", ok: false },
    ]);
    expect(report.checks).toContainEqual({
      name: "post_challenge_matches",
      ok: true,
    });
    expect(report.checks).toContainEqual({
      name: "post_request_preserved",
      ok: true,
    });
    expect(report.paymentCalls).toEqual({
      verify: 0,
      upstream: 0,
      settle: 0,
    });
  } finally {
    mocked.mockRestore();
  }
});
