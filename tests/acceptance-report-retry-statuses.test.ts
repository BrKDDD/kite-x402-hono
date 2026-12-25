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

function withRetry(name: string, patch: Record<string, unknown>) {
  return {
    ...delivery,
    retries: delivery.retries.map((row) =>
      row.name === name ? { ...row, ...patch } : row,
    ),
  };
}

test("retries require the documented numeric status sequences", () => {
  const report = summarizeAcceptance(local, delivery);
  expect(report.ok).toBe(true);
  expect(report.suites).toEqual({ diagnostics: true, delivery: true });
  expect(report.checks.filter((check) => check.suite === "retries")).toEqual([
    {
      suite: "retries",
      name: "cached_success",
      ok: true,
      reason: "passed",
    },
    {
      suite: "retries",
      name: "upstream_recovery",
      ok: true,
      reason: "passed",
    },
    {
      suite: "retries",
      name: "refused_nonce",
      ok: true,
      reason: "passed",
    },
  ]);
});

test("retry status mismatches are invalid results and fail only delivery", () => {
  const cases: [string, unknown][] = [
    ["cached_success", [200, 503]],
    ["cached_success", [200]],
    ["cached_success", [200, 200, 200]],
    ["cached_success", ["200", 200]],
    ["cached_success", []],
    ["cached_success", null],
    ["cached_success", { 0: 200, 1: 200 }],
    ["upstream_recovery", [200, 503, 200]],
    ["upstream_recovery", [503, 200]],
    ["upstream_recovery", [503, 200, 200, 200]],
    ["upstream_recovery", [503, "200", 200]],
    ["upstream_recovery", []],
    ["upstream_recovery", null],
    ["refused_nonce", [402]],
    ["refused_nonce", [402, 200]],
    ["refused_nonce", [402, 402, 402]],
    ["refused_nonce", [402, "402"]],
    ["refused_nonce", []],
    ["refused_nonce", null],
    ["refused_nonce", "402,402"],
    ["refused_nonce", ["SECRET-status", 402]],
  ];

  for (const [name, statuses] of cases) {
    const report = summarizeAcceptance(local, withRetry(name, { statuses }));
    expect(report.ok).toBe(false);
    expect(report.suites).toEqual({ diagnostics: true, delivery: false });
    expect(report.checks.filter((check) => !check.ok)).toEqual([
      {
        suite: "retries",
        name,
        ok: false,
        reason: "invalid_result",
      },
    ]);
    expect(
      report.checks
        .filter((check) => check.suite === "diagnostics")
        .every((check) => check.ok && check.reason === "passed"),
    ).toBe(true);
    const text = formatAcceptanceEvidence(report);
    expect(text).toContain("Result: FAIL");
    expect(JSON.stringify(report)).not.toContain("SECRET");
    expect(text).not.toContain("SECRET");
  }
});

test("omitted retry statuses keep older saved reports compatible", () => {
  const older = {
    ...delivery,
    retries: delivery.retries.map(({ name, ok }) => ({ name, ok })),
  };
  expect(summarizeAcceptance(local, older).ok).toBe(true);
  expect(
    summarizeAcceptance(
      local,
      withRetry("cached_success", { statuses: undefined }),
    ).ok,
  ).toBe(true);
});

test("retry status validation preserves failure, structural and event reasons", () => {
  const failed = summarizeAcceptance(
    local,
    withRetry("cached_success", { ok: false, statuses: [200, 503] }),
  );
  expect(failed.ok).toBe(false);
  expect(
    failed.checks.find(
      (check) => check.suite === "retries" && check.name === "cached_success",
    ),
  ).toMatchObject({ ok: false, reason: "assertion_failed" });

  const missing = summarizeAcceptance(local, {
    ...delivery,
    retries: delivery.retries.slice(1),
  });
  expect(missing.ok).toBe(false);
  expect(
    missing.checks.find(
      (check) => check.suite === "retries" && check.name === "cached_success",
    ),
  ).toMatchObject({ ok: false, reason: "missing" });

  const duplicate = summarizeAcceptance(local, {
    ...delivery,
    retries: [...delivery.retries, delivery.retries[0]],
  });
  expect(duplicate.ok).toBe(false);
  expect(
    duplicate.checks.find(
      (check) => check.suite === "retries" && check.name === "cached_success",
    ),
  ).toMatchObject({ ok: false, reason: "duplicate" });

  const badEvents = summarizeAcceptance(
    local,
    withRetry("refused_nonce", {
      events: ["verify", "upstream", "settle", "SECRET-event"],
    }),
  );
  expect(badEvents.ok).toBe(false);
  expect(
    badEvents.checks.find(
      (check) => check.suite === "retries" && check.name === "refused_nonce",
    ),
  ).toMatchObject({ ok: false, reason: "invalid_result" });
  expect(JSON.stringify(badEvents)).not.toContain("SECRET");
  expect(formatAcceptanceEvidence(badEvents)).not.toContain("SECRET");
});
