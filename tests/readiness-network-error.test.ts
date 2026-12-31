import { expect, spyOn, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

test.each([false, true])(
  "a Fetch network error keeps readiness down (GET fallback: %s)",
  async (fallback) => {
    const methods: (string | undefined)[] = [];
    const mock = spyOn(globalThis, "fetch").mockImplementation((async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      methods.push(init?.method);
      return fallback && init?.method === "HEAD"
        ? new Response(null, { status: 405 })
        : Response.error();
    }) as typeof fetch);
    try {
      const probe = new ReadinessProbe().addTarget({
        name: "upstream",
        url: "https://upstream.example",
      });
      const result = await probe.check();
      expect(result.status).toBe("DOWN");
      expect(result.targets.upstream).toMatchObject({
        name: "upstream",
        healthy: false,
        error: "Probe request failed",
      });
      expect(result.targets.upstream?.statusCode).toBeUndefined();
      expect(await probe.check()).toEqual({ ...result, cached: true });
      expect(methods).toEqual(fallback ? ["HEAD", "GET"] : ["HEAD"]);
    } finally {
      mock.mockRestore();
    }
  },
);
