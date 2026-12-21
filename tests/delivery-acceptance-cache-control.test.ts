import { expect, spyOn, test } from "bun:test";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";

const cases = [
  { value: "x-no-store", expected: false },
  { value: 'private="foo, no-store, bar"', expected: false },
  { value: 'ext="foo\\"bar, no-store, baz"', expected: false },
  { value: 'ext="unterminated, no-store, baz', expected: false },
  { value: "private, No-Store", expected: true },
  { value: "no-store, max-age=0", expected: true },
  { value: "private", expected: false },
];

for (const { value, expected } of cases) {
  test(`delivery acceptance checks Cache-Control ${value}`, async () => {
    const realFetch = globalThis.fetch;
    let intercepted = false;
    const mock = spyOn(globalThis, "fetch").mockImplementation((async (
      input,
      init,
    ) => {
      const response = await realFetch(input, init);
      // The first successful response belongs to the initial success scenario.
      if (intercepted || response.status !== 200) return response;
      intercepted = true;
      const headers = new Headers(response.headers);
      headers.set("cache-control", value);
      return new Response(response.body, {
        status: response.status,
        headers,
      });
    }) as typeof fetch);
    try {
      const report = await runDeliveryAcceptance();
      expect(intercepted).toBe(true);
      expect(report.scenarios.find((s) => s.name === "success")).toEqual({
        name: "success",
        ok: expected,
        status: 200,
        events: ["verify", "upstream", "settle"],
      });
      expect(
        report.scenarios.filter((s) => s.name !== "success").every((s) => s.ok),
      ).toBe(true);
      expect(report.retries).toHaveLength(3);
      expect(report.retries.every((retry) => retry.ok)).toBe(true);
      expect(report.cleanupFailures).toEqual([]);
      expect(report.ok).toBe(expected);
    } finally {
      mock.mockRestore();
    }
  });
}
