import { expect, test } from "bun:test";
import {
  formatAcceptanceEvidence,
  summarizeAcceptance,
} from "../src/acceptance-report.js";

const passing = (name: string) => ({ name, ok: true });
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
  ].map(passing),
};
const delivery = {
  ok: true,
  scope: "simulated-delivery-only",
  cleanupFailures: [],
  scenarios: [
    "unpaid",
    "invalid_payment",
    "success",
    "upstream_failure",
    "settlement_refused",
  ].map(passing),
  retries: ["cached_success", "upstream_recovery", "refused_nonce"].map(
    passing,
  ),
};

test.each(["verify", "upstream", "settle"])(
  "saved %s activity contradicts a passing isolation assertion",
  (operation) => {
    const input = {
      ...local,
      paymentCalls: { ...local.paymentCalls, [operation]: 1 },
    };
    const original = JSON.stringify(input);
    const report = summarizeAcceptance(input, delivery);
    expect(report.ok).toBe(false);
    expect(report.suites).toEqual({ diagnostics: false, delivery: true });
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      {
        suite: "diagnostics",
        name: "no_payment_operations",
        ok: false,
        reason: "assertion_failed",
      },
    ]);
    expect(formatAcceptanceEvidence(report)).toContain(
      "| diagnostics | no_payment_operations | FAIL | assertion_failed |",
    );
    expect(JSON.stringify(input)).toBe(original);
  },
);

test("zero counts preserve passing isolation evidence", () => {
  const report = summarizeAcceptance(local, delivery);
  expect(report.ok).toBe(true);
  expect(report.checks).toHaveLength(21);
  expect(report.checks.every((check) => check.reason === "passed")).toBe(true);
});

test("incomplete call counts cannot establish successful isolation", () => {
  const report = summarizeAcceptance(
    { ...local, paymentCalls: { verify: 0, upstream: 0 } },
    delivery,
  );
  expect(report.checks).toContainEqual({
    suite: "diagnostics",
    name: "no_payment_operations",
    ok: false,
    reason: "invalid_result",
  });
});

test("contradictory counts preserve existing assertion diagnostics", () => {
  const name = "no_payment_operations";
  const other = local.checks.filter((check) => check.name !== name);
  const paymentCalls = { ...local.paymentCalls, verify: 1 };
  for (const { checks, reason } of [
    { checks: other, reason: "missing" },
    { checks: [...local.checks, passing(name)], reason: "duplicate" },
    { checks: [...other, { name, ok: "true" }], reason: "invalid_result" },
    { checks: [...other, { name, ok: false }], reason: "assertion_failed" },
  ] as const) {
    const report = summarizeAcceptance(
      { ...local, checks, paymentCalls },
      delivery,
    );
    expect(report.checks.find((check) => check.name === name)?.reason).toBe(
      reason,
    );
  }
});
