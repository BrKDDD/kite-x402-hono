import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test("POST acceptance detects an unexpected query on one request", async () => {
  const original = globalThis.fetch;
  let postRequests = 0;
  const mocked = spyOn(globalThis, "fetch").mockImplementation(((
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (String(input).endsWith("/v1/post-check")) {
      postRequests++;
      if (postRequests === 1)
        return original(`${input}?mode=unexpected-query-marker`, init);
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(postRequests).toBe(2);
    expect(report.checks).toContainEqual({
      name: "post_request_preserved",
      ok: false,
    });
    expect(report.ok).toBe(false);
    expect(JSON.stringify(report)).not.toContain("unexpected-query-marker");
    for (const check of report.checks) {
      expect(JSON.stringify(check)).not.toContain("unexpected-query-marker");
    }
  } finally {
    mocked.mockRestore();
  }
});
