import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

function postCheckUrl(input: RequestInfo | URL): boolean {
  return String(input).endsWith("/v1/post-check");
}

test("local acceptance fails when a duplicate POST hides a skipped diagnostic", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  let saved: Response | undefined;
  const mocked = spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (!postCheckUrl(input)) return original(input, init);
    calls++;
    if (calls === 1) {
      const first = await original(input, init);
      saved = await original(input, init);
      return first;
    }
    if (calls === 2) {
      if (!saved) throw new Error("missing saved diagnostic response");
      return saved;
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(calls).toBe(2);
    expect(report.checks).toContainEqual({
      name: "post_challenge_matches",
      ok: true,
    });
    expect(report.checks).toContainEqual({
      name: "post_wrong_amount_rejected",
      ok: true,
    });
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "post_request_preserved", ok: false },
    ]);
    expect(report.ok).toBe(false);
    expect(report.paymentCalls).toEqual({ verify: 0, upstream: 0, settle: 0 });
  } finally {
    mocked.mockRestore();
  }
});

test("local acceptance still passes when each POST diagnostic sends one request", async () => {
  const report = await runLocalAcceptance();
  expect(report.checks).toContainEqual({
    name: "post_request_preserved",
    ok: true,
  });
  expect(report.ok).toBe(true);
  expect(report.paymentCalls).toEqual({ verify: 0, upstream: 0, settle: 0 });
});
