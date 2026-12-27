import { expect, test } from "bun:test";
import {
  compareAcceptanceChecks,
  compareAcceptanceOutcomes,
} from "../src/acceptance-comparison.js";
import type { AcceptanceEvidence } from "../src/acceptance-report.js";

type Check = AcceptanceEvidence["checks"][number];

function evidence(
  checks: Check[],
  overrides: Partial<AcceptanceEvidence> = {},
): AcceptanceEvidence {
  return {
    schemaVersion: 2,
    scope: "local-simulation-only",
    ok: true,
    suites: { diagnostics: true, delivery: true },
    checks,
    ...overrides,
  };
}

function accessorCheck(
  base: Omit<Check, "ok">,
  okValues: readonly boolean[],
): { check: Check; reads: () => number } {
  let reads = 0;
  const check = {
    suite: base.suite,
    name: base.name,
    reason: base.reason,
  } as Check;
  Object.defineProperty(check, "ok", {
    enumerable: true,
    get() {
      return okValues[Math.min(reads++, okValues.length - 1)]!;
    },
  });
  return { check, reads: () => reads };
}

test("a single check status accessor is observed once and agrees with its comparison", () => {
  const baseline = {
    suite: "diagnostics" as const,
    name: "unpaid_challenge_matches",
    ok: true,
    reason: "passed" as const,
  };

  for (const [values, change, afterOk] of [
    [[true, false], "unchanged", true],
    [[false, true], "regressed", false],
  ] as const) {
    const { check, reads } = accessorCheck(
      { suite: baseline.suite, name: baseline.name, reason: "passed" },
      values,
    );
    const result = compareAcceptanceChecks(
      evidence([baseline]),
      evidence([check]),
    );
    expect(reads()).toBe(1);
    expect(result).toEqual([
      {
        suite: baseline.suite,
        name: baseline.name,
        change,
        before: { ok: true, reason: "passed" },
        after: { ok: afterOk, reason: "passed" },
      },
    ]);
  }
});

test("a reason accessor is observed once for both classification and reported evidence", () => {
  let reads = 0;
  const after = {
    suite: "diagnostics" as const,
    name: "unpaid_challenge_matches",
    ok: true,
  } as Check;
  Object.defineProperty(after, "reason", {
    enumerable: true,
    get() {
      return reads++ === 0 ? "passed" : "missing";
    },
  });
  const baseline: Check = {
    suite: "diagnostics",
    name: "unpaid_challenge_matches",
    ok: true,
    reason: "passed",
  };

  expect(
    compareAcceptanceChecks(evidence([baseline]), evidence([after])),
  ).toEqual([
    {
      suite: baseline.suite,
      name: baseline.name,
      change: "unchanged",
      before: { ok: true, reason: "passed" },
      after: { ok: true, reason: "passed" },
    },
  ]);
  expect(reads).toBe(1);
});

test("check identity accessors cannot relabel entries after duplicate-key indexing", () => {
  for (const [baselineChecks, currentChecks, change] of [
    [[], "current", "added"],
    ["baseline", [], "removed"],
  ] as const) {
    let nameReads = 0;
    const changing = {
      suite: "diagnostics" as const,
      ok: true,
      reason: "passed" as const,
    } as Check;
    Object.defineProperty(changing, "name", {
      enumerable: true,
      get() {
        return nameReads++ === 0 ? "alpha" : "beta";
      },
    });
    const baseline = evidence(baselineChecks === "baseline" ? [changing] : []);
    const current = evidence(currentChecks === "current" ? [changing] : []);

    const result = compareAcceptanceChecks(baseline, current);
    expect(nameReads).toBe(1);
    expect(result).toEqual([
      {
        suite: "diagnostics",
        name: "alpha",
        change,
        before: change === "removed" ? { ok: true, reason: "passed" } : null,
        after: change === "added" ? { ok: true, reason: "passed" } : null,
      },
    ]);
  }
});

test("outcome comparison snapshots the suites accessor before reading both suites", () => {
  let suiteReads = 0;
  const baseline = {
    schemaVersion: 2,
    scope: "local-simulation-only",
    ok: true,
    checks: [],
    get suites() {
      suiteReads++;
      return suiteReads === 1
        ? { diagnostics: true, delivery: true }
        : { diagnostics: false, delivery: false };
    },
  } as AcceptanceEvidence;
  const current = evidence([], {
    ok: false,
    suites: { diagnostics: false, delivery: false },
  });

  expect(compareAcceptanceOutcomes(baseline, current)).toEqual({
    overall: { before: true, after: false, change: "regressed" },
    suites: {
      diagnostics: { before: true, after: false, change: "regressed" },
      delivery: { before: true, after: false, change: "regressed" },
    },
  });
  expect(suiteReads).toBe(1);
});
