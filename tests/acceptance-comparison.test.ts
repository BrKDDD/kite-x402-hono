import { expect, test } from "bun:test";
import {
  compareAcceptanceChecks,
  compareAcceptanceOutcomes,
} from "../src/acceptance-comparison.js";
import {
  parseAcceptanceEvidence,
  runAcceptanceReport,
} from "../src/acceptance-report.js";
import type { AcceptanceEvidence } from "../src/acceptance-report.js";

type Check = AcceptanceEvidence["checks"][number];
const challenge: Check = {
  suite: "diagnostics",
  name: "unpaid_challenge_matches",
  ok: true,
  reason: "passed",
};
function summary(checks: Check[]) {
  const diagnostics = checks.every(
    (check) => check.suite !== "diagnostics" || check.ok,
  );
  const delivery = checks.every(
    (check) => check.suite === "diagnostics" || check.ok,
  );
  return parseAcceptanceEvidence(
    JSON.stringify({
      schemaVersion: 2,
      scope: "local-simulation-only",
      ok: diagnostics && delivery,
      suites: { diagnostics, delivery },
      checks,
    }),
  );
}

test("matches by suite and name regardless of order and reports membership changes", () => {
  const removed: Check = {
    ...challenge,
    suite: "delivery",
    name: "status:code",
  };
  const added: Check = { ...removed, suite: "retries" };
  const compare = (a: Check[], b: Check[]) =>
    compareAcceptanceChecks(summary(a), summary(b));
  const result = compare([challenge, removed], [added, challenge]);
  expect(compare([removed, challenge], [challenge, added])).toEqual(result);
  expect(
    result.map(({ suite, name, change }) => [suite, name, change]),
  ).toEqual([
    ["delivery", "status:code", "removed"],
    ["diagnostics", challenge.name, "unchanged"],
    ["retries", "status:code", "added"],
  ]);
  expect(result[0]?.after).toBeNull();
  expect(result[2]?.before).toBeNull();
  expect(compare([], [])).toEqual([]);
});

test("preserves before and after evidence for regressions, recoveries and changed failure reasons", () => {
  const failed: Check = { ...challenge, ok: false, reason: "assertion_failed" };
  const missing: Check = { ...failed, reason: "missing" };
  for (const [before, after, change] of [
    [challenge, failed, "regressed"],
    [failed, challenge, "recovered"],
    [failed, missing, "reason_changed"],
    [missing, missing, "unchanged"],
  ] as const) {
    expect(
      compareAcceptanceChecks(summary([before]), summary([after])),
    ).toEqual([
      {
        suite: challenge.suite,
        name: challenge.name,
        change,
        before: { ok: before.ok, reason: before.reason },
        after: { ok: after.ok, reason: after.reason },
      },
    ]);
  }
});

test("rejects ambiguous keys on either side", () => {
  const duplicate = summary([challenge, challenge]);
  const empty = summary([]);
  expect(() => compareAcceptanceChecks(duplicate, empty)).toThrow(
    "baseline summary at checks[1]",
  );
  expect(() => compareAcceptanceChecks(empty, duplicate)).toThrow(
    "current summary at checks[1]",
  );
});

test("rejects empty suite and name keys on either side", () => {
  const empty = summary([]);
  for (const [field, invalid] of [
    ["suite", { ...challenge, suite: "" }],
    ["name", { ...challenge, name: "" }],
  ] as const) {
    const bad = summary([challenge, invalid]);
    expect(() => compareAcceptanceChecks(bad, empty)).toThrow(
      `baseline summary at checks[1] has an empty ${field}`,
    );
    expect(() => compareAcceptanceChecks(empty, bad)).toThrow(
      `current summary at checks[1] has an empty ${field}`,
    );
  }
});

test("compares suite and overall failures when every individual check passes", async () => {
  const passing = await runAcceptanceReport();
  expect(passing.ok).toBe(true);
  expect(passing.checks.every((check) => check.ok)).toBe(true);
  const cleanupFailure = {
    ...passing,
    ok: false,
    suites: { ...passing.suites, delivery: false },
  };
  const outcomes = compareAcceptanceOutcomes(passing, cleanupFailure);
  expect(outcomes).toEqual({
    overall: { before: true, after: false, change: "regressed" },
    suites: {
      diagnostics: { before: true, after: true, change: "unchanged" },
      delivery: { before: true, after: false, change: "regressed" },
    },
  });
  expect(compareAcceptanceChecks(passing, cleanupFailure)).toHaveLength(21);
  expect(
    compareAcceptanceChecks(passing, cleanupFailure).every(
      (check) => check.change === "unchanged",
    ),
  ).toBe(true);
});

test("reports suite and overall recovery while preserving unchanged passing status", async () => {
  const passing = await runAcceptanceReport();
  const failure = {
    ...passing,
    ok: false,
    suites: { ...passing.suites, delivery: false },
  };
  expect(compareAcceptanceOutcomes(failure, passing)).toEqual({
    overall: { before: false, after: true, change: "recovered" },
    suites: {
      diagnostics: { before: true, after: true, change: "unchanged" },
      delivery: { before: false, after: true, change: "recovered" },
    },
  });
});
