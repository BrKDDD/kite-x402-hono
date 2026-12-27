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

type SnapshotCheck = Pick<Check, "suite" | "name" | "ok" | "reason">;

/** Read each check field once; callers may expose mutable evidence getters. */
function snapshotCheck(check: Check): SnapshotCheck {
  const { suite, name, ok, reason } = check;
  return { suite, name, ok, reason };
}

function indexChecks(checks: readonly Check[], side: "baseline" | "current") {
  const index = new Map<string, SnapshotCheck>();
  for (const [position, check] of checks.entries()) {
    const snapshot = snapshotCheck(check);
    // Suite identifiers cannot contain a colon; check names may contain one.
    const key = snapshot.suite + ":" + snapshot.name;
    if (index.has(key)) {
      throw new Error(
        `Duplicate acceptance check in ${side} summary at checks[${position}].`,
      );
    }
    index.set(key, snapshot);
  }
  return index;
}

function classify(
  before: SnapshotCheck | undefined,
  after: SnapshotCheck | undefined,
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
  const { ok: baselineOk, suites: baselineSuites } = baseline;
  const { ok: currentOk, suites: currentSuites } = current;
  const baselineDiagnostics = baselineSuites.diagnostics;
  const baselineDelivery = baselineSuites.delivery;
  const currentDiagnostics = currentSuites.diagnostics;
  const currentDelivery = currentSuites.delivery;
  return {
    overall: compareStatus(baselineOk, currentOk),
    suites: {
      diagnostics: compareStatus(baselineDiagnostics, currentDiagnostics),
      delivery: compareStatus(baselineDelivery, currentDelivery),
    },
  };
}

export function compareAcceptanceChecks(
  baseline: AcceptanceEvidence,
  current: AcceptanceEvidence,
): AcceptanceCheckComparison[] {
  const baselineChecks = baseline.checks;
  const currentChecks = current.checks;
  const previousChecks = indexChecks(baselineChecks, "baseline");
  const currentChecksIndex = indexChecks(currentChecks, "current");
  const result: AcceptanceCheckComparison[] = [];
  for (const key of Array.from(
    new Set([...previousChecks.keys(), ...currentChecksIndex.keys()]),
  ).sort()) {
    const before = previousChecks.get(key);
    const after = currentChecksIndex.get(key);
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
