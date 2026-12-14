import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test("POST acceptance detects an added UTF-8 BOM despite identical decoded text", async () => {
  const original = globalThis.fetch;
  let modified = 0;
  const mocked = spyOn(globalThis, "fetch").mockImplementation(((
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (
      String(input).endsWith("/v1/post-check") &&
      typeof init?.body === "string"
    ) {
      modified++;
      const body = new TextEncoder().encode("\uFEFF" + init.body);
      return original(input, { ...init, body });
    }
    return original(input, init);
  }) as typeof fetch);
  try {
    const report = await runLocalAcceptance();
    expect(modified).toBe(2);
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      { name: "post_request_preserved", ok: false },
    ]);
    expect(report.ok).toBe(false);
    expect(report.paymentCalls).toEqual({ verify: 0, upstream: 0, settle: 0 });
  } finally {
    mocked.mockRestore();
  }
});
