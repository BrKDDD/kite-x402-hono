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

// Successful responses follow the fresh delivery, cached replay, recovery,
// and recovery replay order in the loopback fixture.
for (const [position, scenario, retry] of [
  [2, "success", "cached_success"],
  [3, "upstream_failure", "upstream_recovery"],
  [4, "upstream_failure", "upstream_recovery"],
] as const) {
  for (const value of [null, "private", "private, No-Store"]) {
    test(`${retry} response ${position} with Cache-Control ${value ?? "missing"}`, async () => {
      const expected = await runDeliveryAcceptance();
      expect(expected.ok).toBe(true);
      if (value !== "private, No-Store") {
        expected.ok = false;
        expected.scenarios.find((row) => row.name === scenario)!.ok = false;
        expected.retries.find((row) => row.name === retry)!.ok = false;
      }

      const realFetch = globalThis.fetch;
      let successes = 0;
      const mock = spyOn(globalThis, "fetch").mockImplementation((async (
        input,
        init,
      ) => {
        const response = await realFetch(input, init);
        if (response.status !== 200 || ++successes !== position)
          return response;
        const headers = new Headers(response.headers);
        if (value === null) headers.delete("cache-control");
        else headers.set("cache-control", value);
        return new Response(response.body, {
          status: response.status,
          headers,
        });
      }) as typeof fetch);
      try {
        const report = await runDeliveryAcceptance();
        expect(successes).toBe(4);
        expect(report).toEqual(expected);
      } finally {
        mock.mockRestore();
      }
    });
  }
}
