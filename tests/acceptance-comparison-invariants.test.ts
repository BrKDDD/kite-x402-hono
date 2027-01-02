import { expect, test } from "bun:test";
import {
  type AcceptanceCheckComparison,
  compareAcceptanceChecks,
  compareAcceptanceOutcomes,
} from "../src/acceptance-comparison.js";
import type { AcceptanceEvidence } from "../src/acceptance-report.js";

type Check = AcceptanceEvidence["checks"][number];
const states = [
  { ok: true, reason: "passed" },
  { ok: false, reason: "missing" },
  { ok: false, reason: "duplicate" },
  { ok: false, reason: "invalid_result" },
  { ok: false, reason: "assertion_failed" },
] as const;
const suites = ["diagnostics", "delivery", "retries"] as const;
const unchanged = "unchanged";
const reasonChanged = "reason_changed";
// 用完整决策表表达业务预期，不复制生产实现的 Map 索引或条件分支。
const transitions = [
  [unchanged, "regressed", "regressed", "regressed", "regressed"],
  ["recovered", unchanged, reasonChanged, reasonChanged, reasonChanged],
  ["recovered", reasonChanged, unchanged, reasonChanged, reasonChanged],
  ["recovered", reasonChanged, reasonChanged, unchanged, reasonChanged],
  ["recovered", reasonChanged, reasonChanged, reasonChanged, unchanged],
] as const;

function evidence(checks: Check[]): AcceptanceEvidence {
  const diagnostics = checks.every(
    (check) => check.suite !== "diagnostics" || check.ok,
  );
  const delivery = checks.every(
    (check) => check.suite === "diagnostics" || check.ok,
  );
  return {
    schemaVersion: 2,
    scope: "local-simulation-only",
    ok: diagnostics && delivery,
    suites: { diagnostics, delivery },
    checks,
  };
}

function freeze(report: AcceptanceEvidence): AcceptanceEvidence {
  report.checks.forEach(Object.freeze);
  Object.freeze(report.checks);
  Object.freeze(report.suites);
  return Object.freeze(report);
}

const sameIdentity = (a: Check, b: Check) =>
  a.suite === b.suite && a.name === b.name;
function stateOf(check: Check): 0 | 1 | 2 | 3 | 4 {
  const index = states.findIndex(
    (state) => state.ok === check.ok && state.reason === check.reason,
  );
  if (index < 0) throw new Error("Unknown synthetic check state");
  return index as 0 | 1 | 2 | 3 | 4;
}

function reference(before: Check[], after: Check[]) {
  // 扫描数组寻找身份并分别构造并集，与生产中的拼接键、Map 和 Set 独立。
  const identities = [
    ...before,
    ...after.filter((item) => !before.some((old) => sameIdentity(old, item))),
  ];
  const expected = identities.map<AcceptanceCheckComparison>((identity) => {
    const old = before.find((item) => sameIdentity(item, identity));
    const next = after.find((item) => sameIdentity(item, identity));
    return {
      suite: identity.suite,
      name: identity.name,
      change: !old
        ? "added"
        : !next
          ? "removed"
          : transitions[stateOf(old)]![stateOf(next)],
      before: old ? { ok: old.ok, reason: old.reason } : null,
      after: next ? { ok: next.ok, reason: next.reason } : null,
    };
  });
  return expected.sort((a, b) => {
    if (a.suite !== b.suite) return a.suite < b.suite ? -1 : 1;
    return a.name === b.name ? 0 : a.name < b.name ? -1 : 1;
  });
}

function random(seed: number) {
  let value = seed;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value;
  };
}

function shuffled<T>(items: T[], next: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

test("all reason/status pairs retain evidence and prioritize status transitions", () => {
  for (const suite of suites)
    for (const [i, before] of states.entries())
      for (const [j, after] of states.entries()) {
        const baseline = freeze(
          evidence([{ suite, name: "result", ...before }]),
        );
        const current = freeze(evidence([{ suite, name: "result", ...after }]));
        expect(compareAcceptanceChecks(baseline, current)).toEqual([
          {
            suite,
            name: "result",
            change: transitions[i]![j]!,
            before,
            after,
          },
        ]);
      }
});

test("mixed histories match independent scans in both directions without changing frozen inputs", () => {
  const identities = suites.flatMap((suite) =>
    ["status", "status:code", "", "结果😀"].map((name) => ({ suite, name })),
  );
  const observed = new Set<string>();
  for (let seed = 1; seed <= 192; seed++) {
    const next = random(seed);
    const build = () =>
      shuffled(
        identities.flatMap((identity) => {
          if (next() % 3 === 0) return [];
          return [{ ...identity, ...states[next() % states.length]! }];
        }),
        next,
      );
    const baseline = freeze(evidence(build()));
    const current = freeze(evidence(build()));
    const rawBefore = JSON.stringify([baseline, current]);
    const expected = reference(baseline.checks, current.checks);
    const forward = compareAcceptanceChecks(baseline, current);
    expect(forward).toEqual(expected);
    expect(compareAcceptanceChecks(current, baseline)).toEqual(
      reference(current.checks, baseline.checks),
    );
    expect(compareAcceptanceChecks(baseline, baseline)).toEqual(
      reference(baseline.checks, baseline.checks),
    );
    expect(JSON.stringify([baseline, current])).toBe(rawBefore);
    forward.forEach((row) => observed.add(row.change));
  }
  expect([...observed].sort()).toEqual(
    [
      "added",
      "removed",
      "regressed",
      "recovered",
      reasonChanged,
      unchanged,
    ].sort(),
  );
});

test("input permutations preserve exact ordering and distinguish suites and full Unicode names", () => {
  const checks = suites.flatMap((suite) =>
    ["a:b", "a", "A", "中", "😀", ""].map((name) => ({
      suite,
      name,
      ...states[0],
    })),
  );
  const expected = reference([], checks);
  for (let seed = 1; seed <= 32; seed++) {
    const report = freeze(evidence(shuffled(checks, random(seed))));
    expect(compareAcceptanceChecks(freeze(evidence([])), report)).toEqual(
      expected,
    );
    expect(compareAcceptanceChecks(report, freeze(evidence([])))).toEqual(
      reference(checks, []),
    );
  }
});

test("returned before/after snapshots cannot change inputs or later comparisons", () => {
  const baseline = freeze(
    evidence([{ suite: "diagnostics", name: "status", ...states[0] }]),
  );
  const current = freeze(
    evidence([{ suite: "diagnostics", name: "status", ...states[1] }]),
  );
  const expected = reference(baseline.checks, current.checks);
  const output = compareAcceptanceChecks(baseline, current);
  expect(output[0]!.before).not.toBe(baseline.checks[0]);
  expect(output[0]!.after).not.toBe(current.checks[0]);
  output[0]!.before!.ok = false;
  output[0]!.after!.reason = "duplicate";
  output[0]!.name = "consumer-edit";
  output.length = 0;
  expect(compareAcceptanceChecks(baseline, current)).toEqual(expected);
  expect(baseline.checks[0]!.ok).toBe(true);
  expect(current.checks[0]!.reason).toBe("missing");
});

test("all aggregate outcome pairs use reported suite/overall results including cleanup-only failures", () => {
  const outcomes = [
    { ok: true, diagnostics: true, delivery: true },
    { ok: false, diagnostics: false, delivery: true },
    { ok: false, diagnostics: true, delivery: false },
    { ok: false, diagnostics: false, delivery: false },
    { ok: false, diagnostics: true, delivery: true },
  ];
  const statusTable = [
    [unchanged, "recovered"],
    ["regressed", unchanged],
  ] as const;
  const status = (before: boolean, after: boolean) => ({
    before,
    after,
    change: statusTable[before ? 1 : 0][after ? 1 : 0],
  });
  for (const before of outcomes)
    for (const after of outcomes) {
      const report = (item: (typeof outcomes)[number]) =>
        freeze({
          ...evidence([]),
          ok: item.ok,
          suites: { diagnostics: item.diagnostics, delivery: item.delivery },
        });
      const baseline = report(before);
      const current = report(after);
      const rawBefore = JSON.stringify([baseline, current]);
      expect(compareAcceptanceOutcomes(baseline, current)).toEqual({
        overall: status(before.ok, after.ok),
        suites: {
          diagnostics: status(before.diagnostics, after.diagnostics),
          delivery: status(before.delivery, after.delivery),
        },
      });
      expect(compareAcceptanceChecks(baseline, current)).toEqual([]);
      expect(JSON.stringify([baseline, current])).toBe(rawBefore);
    }
});
