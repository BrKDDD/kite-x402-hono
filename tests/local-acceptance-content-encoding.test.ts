import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test("POST acceptance detects plain JSON incorrectly labeled as gzip", async () => {
  const original = globalThis.fetch;
  let altered = false;
  const mocked = spyOn(globalThis, "fetch").mockImplementation(((
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (!altered && String(input).endsWith("/v1/post-check")) {
      altered = true;
      const headers = new Headers(init?.headers);
      headers.set("content-encoding", "gzip");
      // Preserve the original JSON bytes and change only their declared encoding.
      return original(input, { ...init, headers });
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(altered).toBe(true);
    expect(report.checks).toContainEqual({
      name: "post_request_preserved",
      ok: false,
    });
    expect(report.ok).toBe(false);
    expect(report.paymentCalls).toEqual({ verify: 0, upstream: 0, settle: 0 });
  } finally {
    mocked.mockRestore();
  }
});
