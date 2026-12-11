import { expect, test } from "bun:test";
import {
  summarizeAcceptance,
  formatAcceptanceEvidence,
  parseAcceptanceEvidence,
  runAcceptanceReport,
} from "../src/acceptance-report.js";
import { runLocalAcceptance } from "../src/local-acceptance.js";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";
const fixtures = async () =>
  Promise.all([runLocalAcceptance(), runDeliveryAcceptance()]);

test("archived summary parser preserves passing and failing evidence", async () => {
  const [local, delivery] = await fixtures();
  const passing = summarizeAcceptance(local, delivery);
  const failing = summarizeAcceptance(
    {
      ...local,
      checks: local.checks.map((check) =>
        check.name === "unpaid_challenge_matches"
          ? { ...check, ok: false }
          : check,
      ),
    },
    delivery,
  );
  expect(passing.checks).toHaveLength(21);
  expect(failing.ok).toBe(false);
  expect(failing.checks.filter((check) => !check.ok)).toEqual([
    {
      suite: "diagnostics",
      name: "unpaid_challenge_matches",
      ok: false,
      reason: "assertion_failed",
    },
  ]);
  expect(parseAcceptanceEvidence(JSON.stringify(passing))).toEqual(passing);
  expect(parseAcceptanceEvidence("\uFEFF" + JSON.stringify(failing))).toEqual(
    failing,
  );
});

test("archived summary parser explains malformed and incompatible inputs", async () => {
  const report = await runAcceptanceReport();
  const invalidSummaries = [
    [{ ...report, schemaVersion: 1 }, "schemaVersion 2"],
    [{ ...report, scope: "simulated-delivery-only" }, "local-simulation-only"],
    [{ ...report, ok: "true" }, "boolean ok"],
    [{ ...report, suites: { diagnostics: true } }, "suite results"],
    [{ ...report, checks: undefined }, "checks array"],
    [{ ...report, checks: [null] }, "checks[0] must be an object"],
    [
      { ...report, checks: [{ ...report.checks[0], reason: "unknown" }] },
      "known reason",
    ],
    [[], "JSON object"],
  ] as const;
  for (const [summary, message] of invalidSummaries) {
    expect(() => parseAcceptanceEvidence(JSON.stringify(summary))).toThrow(
      message,
    );
  }
  expect(() => parseAcceptanceEvidence("{")).toThrow("invalid JSON");
});

test("archived summary parser rejects internally contradictory PASS summaries", async () => {
  const report = await runAcceptanceReport();
  expect(report.ok).toBe(true);
  expect(parseAcceptanceEvidence(JSON.stringify(report))).toEqual(report);

  const failCheck = (
    predicate: (check: (typeof report.checks)[number]) => boolean,
  ) =>
    report.checks.map((check) =>
      predicate(check)
        ? { ...check, ok: false, reason: "assertion_failed" as const }
        : check,
    );
  const forged = [
    [
      {
        ...report,
        checks: [
          {
            suite: "diagnostics",
            name: "fake_check",
            ok: false,
            reason: "assertion_failed",
          },
        ],
      },
      "known name",
    ],
    [
      {
        ...report,
        checks: failCheck((check) => check.name === "unpaid_challenge_matches"),
      },
      "ok and suites must match",
    ],
    [
      {
        ...report,
        checks: failCheck((check) => check.suite === "retries"),
      },
      "ok and suites must match",
    ],
    [
      {
        ...report,
        checks: report.checks.map((check, index) =>
          index === 0
            ? { ...check, reason: "assertion_failed" as const }
            : check,
        ),
      },
      "must match its reason",
    ],
    [{ ...report, checks: report.checks.slice(1) }, "every known check"],
    [
      { ...report, checks: [...report.checks, report.checks[0]] },
      "every known check",
    ],
    [
      { ...report, suites: { ...report.suites, diagnostics: false } },
      "ok and suites must match",
    ],
  ] as const;
  for (const [summary, message] of forged) {
    expect(() => parseAcceptanceEvidence(JSON.stringify(summary))).toThrow(
      message,
    );
  }

  // A suite can fail for non-check reasons (for example recorded cleanup
  // failures). That is a legitimate FAIL report and must still be readable.
  const [local, delivery] = await fixtures();
  const suiteOnlyFailure = summarizeAcceptance(local, {
    ...delivery,
    cleanupFailures: ["unpaid"],
  });
  expect(suiteOnlyFailure.checks.every((check) => check.ok)).toBe(true);
  expect(suiteOnlyFailure.ok).toBe(false);
  expect(parseAcceptanceEvidence(JSON.stringify(suiteOnlyFailure))).toEqual(
    suiteOnlyFailure,
  );
});

test("schema 2 rejects old reports and every failed or missing POST check", async () => {
  const [l, d] = await fixtures();
  const postChecks = l.checks.filter((c) => c.name.startsWith("post_"));
  expect(postChecks).toHaveLength(3);
  const old = summarizeAcceptance(
    { ...l, checks: l.checks.filter((c) => !c.name.startsWith("post_")) },
    d,
  );
  expect(old.ok).toBe(false);
  expect(old.checks.filter((c) => c.reason === "missing")).toHaveLength(3);
  for (const post of postChecks) {
    for (const checks of [
      l.checks.filter((c) => c.name !== post.name),
      l.checks.map((c) => (c.name === post.name ? { ...c, ok: false } : c)),
      [...l.checks, post],
    ])
      expect(summarizeAcceptance({ ...l, checks }, d).ok).toBe(false);
  }
  expect(JSON.stringify(summarizeAcceptance(l, d))).not.toContain(
    "本地 POST 验收",
  );
});
test("combined report requires all twenty-one checks and explicit simulation scope", async () => {
  const r = await runAcceptanceReport();
  expect(r.ok).toBe(true);
  expect(r.schemaVersion).toBe(2);
  expect(r.checks).toHaveLength(21);
  expect(r.scope).toBe("local-simulation-only");
  expect(formatAcceptanceEvidence(r)).toContain(
    "No real cryptographic verification",
  );
});
test("missing, duplicate, false and nonboolean results cannot be counted as passes", async () => {
  const [l, d] = await fixtures();
  for (const checks of [
    l.checks.slice(1),
    [...l.checks, l.checks[0]],
    l.checks.map((c, i) => (i === 0 ? { ...c, ok: "true" } : c)),
    l.checks.map((c, i) => (i === 0 ? { ...c, ok: false } : c)),
  ])
    expect(summarizeAcceptance({ ...l, checks }, d).ok).toBe(false);
  expect(summarizeAcceptance(l, { ...d, retries: [] }).ok).toBe(false);
  expect(
    summarizeAcceptance(
      { ...l, paymentCalls: { verify: 1, upstream: 0, settle: 0 } },
      d,
    ).ok,
  ).toBe(false);
  expect(summarizeAcceptance(l, { ...d, scope: "on-chain" }).ok).toBe(false);
  expect(summarizeAcceptance(l, { ...d, ok: false }).ok).toBe(false);
});
test("only fixed identifiers and booleans survive untrusted extra fields", async () => {
  const [l, d] = await fixtures();
  const secret = "SECRET-wallet-signature-url";
  const r = summarizeAcceptance(
    { ...l, secret, checks: l.checks.map((c) => ({ ...c, secret })) },
    { ...d, secret },
  );
  expect(r.ok).toBe(true);
  expect(JSON.stringify(r)).not.toContain(secret);
  expect(formatAcceptanceEvidence(r)).not.toContain(secret);
  const bad = summarizeAcceptance(
    { ...l, checks: [{ name: secret, ok: true }] },
    d,
  );
  expect(bad.ok).toBe(false);
  expect(formatAcceptanceEvidence(bad)).not.toContain(secret);
});
test("invalid inputs produce fixed failed evidence", () => {
  for (const value of [null, undefined, [], "secret", {}]) {
    const r = summarizeAcceptance(value, value);
    expect(r.ok).toBe(false);
    expect(r.checks).toHaveLength(21);
  }
});

test("failure reasons distinguish missing duplicate malformed and failed checks", async () => {
  const [l, d] = await fixtures();
  const cases = [
    { checks: l.checks.slice(1), reason: "missing" },
    { checks: [...l.checks, l.checks[0]], reason: "duplicate" },
    {
      checks: l.checks.map((c, i) => (i === 0 ? { ...c, ok: "SECRET" } : c)),
      reason: "invalid_result",
    },
    {
      checks: l.checks.map((c, i) => (i === 0 ? { ...c, ok: false } : c)),
      reason: "assertion_failed",
    },
  ] as const;
  for (const c of cases) {
    const r = summarizeAcceptance({ ...l, checks: c.checks }, d);
    expect(r.checks[0]?.reason).toBe(c.reason);
    expect(formatAcceptanceEvidence(r)).toContain("Troubleshooting:");
    expect(formatAcceptanceEvidence(r)).not.toContain("SECRET");
  }
  expect(
    summarizeAcceptance(l, d).checks.every((c) => c.reason === "passed"),
  ).toBe(true);
  expect(formatAcceptanceEvidence(summarizeAcceptance(l, d))).not.toContain(
    "Troubleshooting:",
  );
});
test("suite failure retains guidance even when individual checks pass", async () => {
  const [l, d] = await fixtures();
  const r = summarizeAcceptance(l, { ...d, ok: false });
  expect(r.checks.every((c) => c.ok)).toBe(true);
  expect(r.ok).toBe(false);
  expect(formatAcceptanceEvidence(r)).toContain(
    "If all checks pass but a suite fails",
  );
});

test("the reason and verdict use the same observed check result", () => {
  let reads = 0;
  const check = {
    name: "valid_configuration",
    get ok() {
      return ++reads > 1;
    },
  };
  const report = summarizeAcceptance({ checks: [check] }, {});
  expect(report.checks[0]).toMatchObject({
    ok: false,
    reason: "assertion_failed",
  });
  expect(reads).toBe(1);
});

test("a received delivery report cannot pass with recorded cleanup failures", async () => {
  const [local, delivery] = await fixtures();
  for (const cleanupFailures of [["unpaid"], null, "unpaid"]) {
    const report = summarizeAcceptance(local, { ...delivery, cleanupFailures });
    expect(report.checks.every((check) => check.ok)).toBe(true);
    expect(report.suites).toEqual({ diagnostics: true, delivery: false });
    expect(report.ok).toBe(false);
  }
  const { cleanupFailures: _cleanupFailures, ...olderDelivery } = delivery;
  expect(summarizeAcceptance(local, olderDelivery).ok).toBe(true);
});
