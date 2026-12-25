import { expect, spyOn, test } from "bun:test";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";

test.each([503, 402])(
  "delivery acceptance cancels rejected initial HTTP %i response bodies",
  async (status) => {
    const responses: Response[] = [];
    const cancelled: number[] = [];
    const mock = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () => {
          const index = responses.length;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1]));
            },
            cancel() {
              cancelled.push(index);
            },
          });
          // The 402 deliberately lacks the required challenge header.
          const response = new Response(body, { status });
          responses.push(response);
          return response;
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    try {
      const report = await runDeliveryAcceptance();
      expect(report.ok).toBe(false);
      expect(report.scenarios).toHaveLength(5);
      expect(responses).toHaveLength(5);
      expect(report.retries).toEqual([]);
      expect(report.cleanupFailures).toEqual([]);
      for (const scenario of report.scenarios) {
        expect(scenario).toMatchObject({ ok: false, status, events: [] });
      }
      expect(cancelled).toEqual([0, 1, 2, 3, 4]);
    } finally {
      mock.mockRestore();
      for (const response of responses) {
        if (!response.bodyUsed) await response.body?.cancel();
      }
    }
  },
);
