import type { AcceptanceEvidence } from "./acceptance-report.js";

type Check = AcceptanceEvidence["checks"][number];

export interface AcceptanceStatusComparison {
  before: boolean;
  after: boolean;
  change: "unchanged" | "regressed" | "recovered";
}

export interface AcceptanceOutcomeComparison {
  overall: AcceptanceStatusComparison;
  suites: {
    diagnostics: AcceptanceStatusComparison;
    delivery: AcceptanceStatusComparison;
  };
}

export interface AcceptanceCheckComparison {
  suite: Check["suite"];
  name: string;
  change:
    | "added"
    | "removed"
    | "regressed"
    | "recovered"
    | "reason_changed"
    | "unchanged";
  before: Pick<Check, "ok" | "reason"> | null;
  after: Pick<Check, "ok" | "reason"> | null;
}

function indexChecks(checks: readonly Check[], side: "baseline" | "current") {
  const index = new Map<string, Check>();
  for (const [position, check] of checks.entries()) {
    // Suite identifiers cannot contain a colon; check names may contain one.
    const key = check.suite + ":" + check.name;
    if (index.has(key)) {
      throw new Error(
        `Duplicate acceptance check in ${side} summary at checks[${position}].`,
      );
    }
    index.set(key, check);
  }
  return index;
}

function classify(
  before: Check | undefined,
  after: Check | undefined,
): AcceptanceCheckComparison["change"] {
  if (!before) return "added";
  if (!after) return "removed";
  if (before.ok !== after.ok) return after.ok ? "recovered" : "regressed";
  if (before.reason !== after.reason) return "reason_changed";
  return "unchanged";
}

function compareStatus(
  before: boolean,
  after: boolean,
): AcceptanceStatusComparison {
  return {
    before,
    after,
    change: before === after ? "unchanged" : after ? "recovered" : "regressed",
  };
}

export function compareAcceptanceOutcomes(
  baseline: AcceptanceEvidence,
  current: AcceptanceEvidence,
): AcceptanceOutcomeComparison {
  return {
    overall: compareStatus(baseline.ok, current.ok),
    suites: {
      diagnostics: compareStatus(
        baseline.suites.diagnostics,
        current.suites.diagnostics,
      ),
      delivery: compareStatus(
        baseline.suites.delivery,
        current.suites.delivery,
      ),
    },
  };
}

export function compareAcceptanceChecks(
  baseline: AcceptanceEvidence,
  current: AcceptanceEvidence,
): AcceptanceCheckComparison[] {
  const previousChecks = indexChecks(baseline.checks, "baseline");
  const currentChecks = indexChecks(current.checks, "current");
  const result: AcceptanceCheckComparison[] = [];
  for (const key of Array.from(
    new Set([...previousChecks.keys(), ...currentChecks.keys()]),
  ).sort()) {
    const before = previousChecks.get(key);
    const after = currentChecks.get(key);
    const { suite, name } = (before ?? after)!;
    result.push({
      suite,
      name,
      change: classify(before, after),
      before: before ? { ok: before.ok, reason: before.reason } : null,
      after: after ? { ok: after.ok, reason: after.reason } : null,
    });
  }
  return result;
}
