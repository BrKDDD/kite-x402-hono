import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test.each([
  ["/healthz", null, false],
  ["/readyz", "private, max-age=60", false],
  ["/healthz", 'ext="foo, no-store, bar"', false],
  ["/readyz", "private, No-Store", true],
] as const)(
  "local acceptance checks %s Cache-Control %j",
  async (path, cache, ok) => {
    const fetch = globalThis.fetch;
    let changed = false;
    const mock = spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const response = await fetch(input, init);
      const url = new URL(input instanceof Request ? input.url : input);
      if (changed || url.pathname !== path) return response;
      changed = true;
      const headers = new Headers(response.headers);
      if (cache === null) headers.delete("Cache-Control");
      else headers.set("Cache-Control", cache);
      return new Response(response.body, { status: response.status, headers });
    }) as typeof globalThis.fetch);

    try {
      const report = await runLocalAcceptance();
      expect(changed).toBe(true);
      expect(report.ok).toBe(ok);
      expect(report.checks.filter((check) => !check.ok)).toEqual(
        ok ? [] : [{ name: `service:${path}`, ok: false }],
      );
      expect(report.paymentCalls).toEqual({
        verify: 0,
        upstream: 0,
        settle: 0,
      });
    } finally {
      mock.mockRestore();
    }
  },
);
