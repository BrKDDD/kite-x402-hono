import { expect, test } from "bun:test";
import {
  formatAcceptanceEvidence,
  summarizeAcceptance,
} from "../src/acceptance-report.js";

const local = {
  ok: true,
  scope: "local-simulation-only",
  paymentCalls: { verify: 0, upstream: 0, settle: 0 },
  checks: [
    "valid_configuration",
    "invalid_configuration_rejected",
    "service:/healthz",
    "service:/readyz",
    "service:/.well-known/x402",
    "wrong_network_rejected",
    "unpaid_challenge_matches",
    "wrong_amount_rejected",
    "wrong_recipient_rejected",
    "post_challenge_matches",
    "post_wrong_amount_rejected",
    "post_request_preserved",
    "no_payment_operations",
  ].map((name) => ({ name, ok: true })),
};

const delivery = {
  ok: true,
  scope: "simulated-delivery-only",
  cleanupFailures: [],
  scenarios: [
    { name: "unpaid", ok: true, status: 402, events: [] },
    { name: "invalid_payment", ok: true, status: 402, events: ["verify"] },
    {
      name: "success",
      ok: true,
      status: 200,
      events: ["verify", "upstream", "settle"],
    },
    {
      name: "upstream_failure",
      ok: true,
      status: 503,
      events: ["verify", "upstream"],
    },
    {
      name: "settlement_refused",
      ok: true,
      status: 402,
      events: ["verify", "upstream", "settle"],
    },
  ],
  retries: [
    {
      name: "cached_success",
      ok: true,
      statuses: [200, 200],
      events: ["verify", "upstream", "settle"],
    },
    {
      name: "upstream_recovery",
      ok: true,
      statuses: [503, 200, 200],
      events: ["verify", "upstream", "verify", "upstream", "settle"],
    },
    {
      name: "refused_nonce",
      ok: true,
      statuses: [402, 402],
      events: ["verify", "upstream", "settle"],
    },
  ],
};

test("saved delivery assertions cannot pass with contradictory call traces", () => {
  expect(summarizeAcceptance(local, delivery).ok).toBe(true);
  const cases = [
    ["scenarios", "unpaid", ["verify"]],
    ["scenarios", "invalid_payment", ["verify", "upstream"]],
    ["scenarios", "success", ["verify", "settle", "upstream"]],
    ["scenarios", "upstream_failure", ["verify", "upstream", "settle"]],
    ["scenarios", "settlement_refused", ["verify", "upstream"]],
    ["retries", "cached_success", ["verify", "upstream", "settle", "verify"]],
    ["retries", "upstream_recovery", ["verify", "upstream", "settle"]],
    ["retries", "refused_nonce", ["verify", "upstream", "settle", "PRIVATE"]],
    ["scenarios", "success", null],
    ["retries", "cached_success", "verify,upstream,settle"],
  ] as const;

  for (const [group, name, events] of cases) {
    const altered = {
      ...delivery,
      [group]: delivery[group].map((row) =>
        row.name === name ? { ...row, events } : row,
      ),
    };
    const report = summarizeAcceptance(local, altered);
    expect(report.ok).toBe(false);
    expect(report.suites).toEqual({ diagnostics: true, delivery: false });
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      {
        suite: group === "scenarios" ? "delivery" : "retries",
        name,
        ok: false,
        reason: "invalid_result",
      },
    ]);
    expect(formatAcceptanceEvidence(report)).toContain("Result: FAIL");
    expect(JSON.stringify(report)).not.toContain("PRIVATE");
  }
});

test("omitted traces remain compatible and explicit failures retain their reason", () => {
  const older = {
    ...delivery,
    scenarios: delivery.scenarios.map(({ name, ok }) => ({ name, ok })),
    retries: delivery.retries.map(({ name, ok }) => ({ name, ok })),
  };
  expect(summarizeAcceptance(local, older).ok).toBe(true);

  const failed = summarizeAcceptance(local, {
    ...delivery,
    scenarios: delivery.scenarios.map((row) =>
      row.name === "success" ? { ...row, ok: false, events: [] } : row,
    ),
  });
  expect(failed.ok).toBe(false);
  expect(failed.checks.find((row) => row.name === "success")).toMatchObject({
    ok: false,
    reason: "assertion_failed",
  });
});
