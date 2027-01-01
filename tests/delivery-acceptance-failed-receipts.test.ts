import { expect, spyOn, test } from "bun:test";
import {
  runDeliveryAcceptance,
  type DeliveryAcceptanceReport,
} from "../src/delivery-acceptance.js";

type Scenario = DeliveryAcceptanceReport["scenarios"][number]["name"];
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64");
const network = "eip155:2368";
const payer = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
const successful = encode({
  success: true,
  transaction: "simulation-not-a-chain-transaction",
  network,
  payer,
});
const refused = {
  success: false,
  transaction: "",
  network,
  payer,
  errorReason: "synthetic_rejection",
};

async function runWithMutation(position: number, value: string | null) {
  const realFetch = globalThis.fetch;
  let requests = 0;
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input,
    init,
  ) => {
    const response = await realFetch(input, init);
    requests++;
    if (requests !== position) return response;
    const headers = new Headers(response.headers);
    if (value === null) headers.delete("payment-response");
    else headers.set("payment-response", value);
    return new Response(response.body, { status: response.status, headers });
  }) as typeof fetch);
  try {
    const report = await runDeliveryAcceptance();
    expect(requests).toBeGreaterThanOrEqual(position);
    return report;
  } finally {
    mock.mockRestore();
  }
}

// Initial unpaid challenges are requests 1, 2, 4, 7 and 11.
// Invalid payment is 3 and the refused-nonce retry is 13.
const unexpected: {
  label: string;
  position: number;
  scenario: Scenario;
  value: string;
}[] = [
  {
    label: "unpaid scenario",
    position: 1,
    scenario: "unpaid",
    value: successful,
  },
  {
    label: "invalid-payment challenge",
    position: 2,
    scenario: "invalid_payment",
    value: successful,
  },
  {
    label: "invalid payment",
    position: 3,
    scenario: "invalid_payment",
    value: successful,
  },
  {
    label: "invalid payment with empty receipt",
    position: 3,
    scenario: "invalid_payment",
    value: "",
  },
  {
    label: "success challenge",
    position: 4,
    scenario: "success",
    value: successful,
  },
  {
    label: "upstream-failure challenge",
    position: 7,
    scenario: "upstream_failure",
    value: successful,
  },
  {
    label: "refused-settlement challenge",
    position: 11,
    scenario: "settlement_refused",
    value: successful,
  },
  {
    label: "refused-nonce retry",
    position: 13,
    scenario: "settlement_refused",
    value: successful,
  },
];

for (const item of unexpected) {
  test(
    "delivery acceptance rejects a settlement receipt on " + item.label,
    async () => {
      const report = await runWithMutation(item.position, item.value);
      expect(report.ok).toBe(false);
      expect(report.scenarios.filter((s) => !s.ok).map((s) => s.name)).toEqual([
        item.scenario,
      ]);
      expect(report.retries.filter((r) => !r.ok).map((r) => r.name)).toEqual(
        item.position === 13 ? ["refused_nonce"] : [],
      );
      if (item.position === 13) {
        expect(
          report.retries.find((r) => r.name === "refused_nonce")?.statuses,
        ).toEqual([402, 402]);
      }
      expect(report.cleanupFailures).toEqual([]);
    },
  );
}

for (const [label, value] of [
  ["missing", null],
  ["empty", ""],
  ["malformed", "%%%"],
  ["null object", encode(null)],
  ["array", encode([])],
  ["successful", successful],
  ["successful without transaction", encode({ ...refused, success: true })],
  [
    "with transaction",
    encode({ ...refused, transaction: "simulation-not-a-chain-transaction" }),
  ],
  ["without transaction field", encode({ success: false, network, payer })],
  ["different network", encode({ ...refused, network: "eip155:2366" })],
  ["different payer", encode({ ...refused, payer: "0x" + "11".repeat(20) })],
] as const) {
  test(
    "delivery acceptance rejects " + label + " refused-settlement receipt",
    async () => {
      const report = await runWithMutation(12, value);
      expect(report.ok).toBe(false);
      expect(
        report.scenarios.find((s) => s.name === "settlement_refused"),
      ).toEqual({
        name: "settlement_refused",
        ok: false,
        status: 402,
        events: ["verify", "upstream", "settle"],
      });
      expect(report.scenarios.filter((s) => !s.ok).map((s) => s.name)).toEqual([
        "settlement_refused",
      ]);
      expect(report.retries.every((r) => r.ok)).toBe(true);
      expect(report.cleanupFailures).toEqual([]);
    },
  );
}

test("delivery acceptance accepts the legitimate refused-settlement receipt", async () => {
  const report = await runWithMutation(12, encode(refused));
  expect(report.ok).toBe(true);
  expect(report.scenarios.every((s) => s.ok)).toBe(true);
  expect(report.retries.every((r) => r.ok)).toBe(true);
});
