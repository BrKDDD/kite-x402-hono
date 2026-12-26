import type { PaymentRequired } from "@x402/core/types";
import { expect, spyOn, test } from "bun:test";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";

const fixtures: [string, (challenge: PaymentRequired) => string][] = [
  ["empty object", () => "{}"],
  ["empty requirements", () => '{"x402Version":2,"accepts":[]}'],
  ["invalid JSON", () => "invalid JSON"],
  [
    "wrong version",
    (challenge) => JSON.stringify({ ...challenge, x402Version: 1 }),
  ],
  [
    "wrong scheme",
    (challenge) => withRequirements(challenge, { scheme: "upto" }),
  ],
  [
    "wrong network",
    (challenge) => withRequirements(challenge, { network: "eip155:2366" }),
  ],
  ["wrong amount", (challenge) => withRequirements(challenge, { amount: "1" })],
  [
    "wrong recipient",
    (challenge) =>
      withRequirements(challenge, {
        payTo: "0x0000000000000000000000000000000000000001",
      }),
  ],
  [
    "wrong asset",
    (challenge) =>
      withRequirements(challenge, {
        asset: "0x0000000000000000000000000000000000000000",
      }),
  ],
];

function withRequirements(
  challenge: PaymentRequired,
  changed: Partial<PaymentRequired["accepts"][number]>,
): string {
  return JSON.stringify({
    ...challenge,
    accepts: [{ ...challenge.accepts[0], ...changed }],
  });
}

test.each(fixtures)(
  "unpaid delivery rejects an initial challenge with %s",
  async (_name, mutate) => {
    const original = globalThis.fetch;
    let intercepted = false;
    const mock = spyOn(globalThis, "fetch").mockImplementation((async (
      input,
      init,
    ) => {
      const response = await original(input, init);
      if (intercepted || response.status !== 402) return response;
      intercepted = true;
      const headers = new Headers(response.headers);
      const encoded = headers.get("payment-required");
      if (!encoded) throw new Error("Expected a baseline challenge");
      const challenge = JSON.parse(
        Buffer.from(encoded, "base64").toString(),
      ) as PaymentRequired;
      headers.set(
        "payment-required",
        Buffer.from(mutate(challenge)).toString("base64"),
      );
      return new Response(response.body, {
        status: response.status,
        headers,
      });
    }) as typeof fetch);
    try {
      const report = await runDeliveryAcceptance();
      expect(intercepted).toBe(true);
      expect(report.scenarios[0]).toEqual({
        name: "unpaid",
        ok: false,
        status: 402,
        events: [],
      });
      expect(report.ok).toBe(false);
      expect(report.scenarios.slice(1).every((scenario) => scenario.ok)).toBe(
        true,
      );
      expect(report.retries).toHaveLength(3);
      expect(report.retries.every((retry) => retry.ok)).toBe(true);
      expect(report.cleanupFailures).toEqual([]);
    } finally {
      mock.mockRestore();
    }
  },
);
