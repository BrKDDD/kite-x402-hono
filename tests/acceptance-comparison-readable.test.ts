import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { formatAcceptanceComparison } from "../src/acceptance-compare.js";
import type {
  AcceptanceCheckComparison,
  AcceptanceOutcomeComparison,
} from "../src/acceptance-comparison.js";
import type { AcceptanceEvidence } from "../src/acceptance-report.js";
import { parseAcceptanceEvidence } from "../src/acceptance-report.js";

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

test("readable comparison aggregates every change category without changing evidence", () => {
  const failed = { before: false, after: false, change: "unchanged" } as const;
  const outcomes: AcceptanceOutcomeComparison =
    freeze<AcceptanceOutcomeComparison>({
      overall: { ...failed },
      suites: { diagnostics: { ...failed }, delivery: { ...failed } },
    });
  const checks: AcceptanceCheckComparison[] = freeze<
    AcceptanceCheckComparison[]
  >([
    {
      suite: "retries",
      name: "new",
      change: "added",
      before: null,
      after: { ok: false, reason: "missing" },
    },
    {
      suite: "diagnostics",
      name: "stable",
      change: "unchanged",
      before: { ok: true, reason: "passed" },
      after: { ok: true, reason: "passed" },
    },
    {
      suite: "delivery",
      name: "worse",
      change: "regressed",
      before: { ok: true, reason: "passed" },
      after: { ok: false, reason: "assertion_failed" },
    },
    {
      suite: "diagnostics",
      name: "different",
      change: "reason_changed",
      before: { ok: false, reason: "missing" },
      after: { ok: false, reason: "duplicate" },
    },
    {
      suite: "retries",
      name: "old",
      change: "removed",
      before: { ok: true, reason: "passed" },
      after: null,
    },
    {
      suite: "delivery",
      name: "better",
      change: "recovered",
      before: { ok: false, reason: "invalid_result" },
      after: { ok: true, reason: "passed" },
    },
    {
      suite: "retries",
      name: "still failing",
      change: "unchanged",
      before: { ok: false, reason: "assertion_failed" },
      after: { ok: false, reason: "assertion_failed" },
    },
  ]);
  const baseline = freeze({ ok: false });
  const current = freeze({ ok: false });
  const original = JSON.stringify({ baseline, current, outcomes, checks });
  // 输入故意混排；汇总顺序与类别计数属于调用方阅读契约，原证据不能被排序或改写。
  const expected = [
    "Acceptance comparison",
    "Baseline overall: FAIL",
    "Current overall: FAIL",
    "Overall change: FAIL -> FAIL (UNCHANGED)",
    "",
    "Suites",
    "diagnostics: FAIL -> FAIL (UNCHANGED)",
    "delivery: FAIL -> FAIL (UNCHANGED)",
    "",
    "Checks: regressed 1, recovered 1, reason_changed 1, added 1, removed 1, unchanged 2",
    "",
    "Changed checks",
    "- retries / new: added (absent -> FAIL / missing)",
    "- delivery / worse: regressed (PASS / passed -> FAIL / assertion_failed)",
    "- diagnostics / different: reason_changed (FAIL / missing -> FAIL / duplicate)",
    "- retries / old: removed (PASS / passed -> absent)",
    "- delivery / better: recovered (FAIL / invalid_result -> PASS / passed)",
  ].join("\n");
  expect(formatAcceptanceComparison(baseline, current, outcomes, checks)).toBe(
    expected,
  );
  expect(formatAcceptanceComparison(baseline, current, outcomes, checks)).toBe(
    expected,
  );
  expect(JSON.stringify({ baseline, current, outcomes, checks })).toBe(
    original,
  );
});

test("readable comparison keeps suite failures visible when no check changes exist", () => {
  // 空检查不是全套验收成功的证据；套件可能因检查项以外的条件失败。
  const outcomes: AcceptanceOutcomeComparison =
    freeze<AcceptanceOutcomeComparison>({
      overall: { before: true, after: false, change: "regressed" },
      suites: {
        diagnostics: { before: true, after: true, change: "unchanged" },
        delivery: { before: true, after: false, change: "regressed" },
      },
    });
  expect(
    formatAcceptanceComparison({ ok: true }, { ok: false }, outcomes, []),
  ).toBe(
    [
      "Acceptance comparison",
      "Baseline overall: PASS",
      "Current overall: FAIL",
      "Overall change: PASS -> FAIL (REGRESSED)",
      "",
      "Suites",
      "diagnostics: PASS -> PASS (UNCHANGED)",
      "delivery: PASS -> FAIL (REGRESSED)",
      "",
      "Checks: no checks",
    ].join("\n"),
  );
});

// 显式保存既有21项名称；完整且自洽的档案也能用于更严格的已开解析器PR。
function savedEvidence(): AcceptanceEvidence {
  const names = {
    diagnostics: [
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
    ],
    delivery: [
      "unpaid",
      "invalid_payment",
      "success",
      "upstream_failure",
      "settlement_refused",
    ],
    retries: ["cached_success", "upstream_recovery", "refused_nonce"],
  };
  const checks: AcceptanceEvidence["checks"] = [];
  for (const suite of ["diagnostics", "delivery", "retries"] as const) {
    for (const name of names[suite])
      checks.push({ suite, name, ok: true, reason: "passed" });
  }
  return {
    schemaVersion: 2,
    scope: "local-simulation-only",
    ok: true,
    suites: { diagnostics: true, delivery: true },
    checks,
  };
}

function setCheck(
  report: AcceptanceEvidence,
  suite: string,
  name: string,
  ok: boolean,
  reason: AcceptanceEvidence["checks"][number]["reason"],
) {
  const check = report.checks.find(
    (item) => item.suite === suite && item.name === name,
  );
  if (!check) throw new Error("Fixture requires an existing check.");
  Object.assign(check, { ok, reason });
}

const cli = fileURLToPath(
  new URL("../src/acceptance-compare.ts", import.meta.url),
);
async function withSavedReports(
  baseline: AcceptanceEvidence,
  current: AcceptanceEvidence,
  check: (
    run: (
      json?: boolean,
    ) => Promise<{ code: number; stdout: string; stderr: string }>,
  ) => Promise<void>,
) {
  const directory = mkdtempSync(join(tmpdir(), "kite-readable-comparison-"));
  const files = [
    join(directory, "baseline.json"),
    join(directory, "current.json"),
  ];
  const contents = [JSON.stringify(baseline), JSON.stringify(current)];
  try {
    // 先确认两份完整档案能被当前公共解析器无损接受，再核对真实CLI。
    expect(parseAcceptanceEvidence(contents[0]!)).toEqual(baseline);
    expect(parseAcceptanceEvidence(contents[1]!)).toEqual(current);
    files.forEach((file, index) => writeFileSync(file, contents[index]!));
    await check(async (json = false) => {
      // 每个用例只执行一个真实CLI，异步消费两路输出；沿用原5秒限制。
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          cli,
          ...files,
          ...(json ? ["--json"] : []),
        ],
        {
          cwd: directory,
          stdin: "ignore",
          windowsHide: true,
          stdout: "pipe",
          stderr: "pipe",
          timeout: 5000,
        },
      );
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { code, stdout, stderr };
    });
    files.forEach((file, index) =>
      expect(readFileSync(file, "utf8")).toBe(contents[index]!),
    );
  } finally {
    // 只清理由本次mkdtemp生成的夹具，原目录及调用方档案保留。
    if (resolve(directory, "..") !== resolve(tmpdir()))
      throw new Error("Unexpected fixture directory.");
    rmSync(directory, { recursive: true, force: true });
  }
}

test.each(["readable", "json"] as const)(
  "saved comparison CLI distinguishes mixed evidence in %s mode",
  async (mode) => {
    const baseline = savedEvidence();
    const current = savedEvidence();
    setCheck(
      baseline,
      "diagnostics",
      "valid_configuration",
      false,
      "assertion_failed",
    );
    setCheck(baseline, "diagnostics", "service:/healthz", false, "missing");
    setCheck(
      current,
      "diagnostics",
      "service:/healthz",
      false,
      "invalid_result",
    );
    setCheck(current, "delivery", "unpaid", false, "assertion_failed");
    baseline.ok = current.ok = false;
    baseline.suites.diagnostics = current.suites.diagnostics = false;
    current.suites.delivery = false;
    await withSavedReports(baseline, current, async (run) => {
      const result = await run(mode === "json");
      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      if (mode === "readable") {
        expect(result.stdout).toContain(
          "Overall change: FAIL -> FAIL (UNCHANGED)\n",
        );
        expect(result.stdout).toContain(
          "diagnostics: FAIL -> FAIL (UNCHANGED)\n",
        );
        expect(result.stdout).toContain("delivery: PASS -> FAIL (REGRESSED)\n");
        expect(result.stdout).toContain(
          "Checks: regressed 1, recovered 1, reason_changed 1, unchanged 18\n",
        );
        expect(result.stdout.split("Changed checks\n")[1]).toBe(
          [
            "- delivery / unpaid: regressed (PASS / passed -> FAIL / assertion_failed)",
            "- diagnostics / service:/healthz: reason_changed (FAIL / missing -> FAIL / invalid_result)",
            "- diagnostics / valid_configuration: recovered (FAIL / assertion_failed -> PASS / passed)",
            "",
          ].join("\n"),
        );
      } else {
        const parsed = JSON.parse(result.stdout);
        expect(parsed.outcomes.overall).toEqual({
          before: false,
          after: false,
          change: "unchanged",
        });
        expect(
          parsed.checks
            .filter(
              (item: AcceptanceCheckComparison) => item.change !== "unchanged",
            )
            .map((item: AcceptanceCheckComparison) => item.change),
        ).toEqual(["regressed", "reason_changed", "recovered"]);
        expect(parsed.checks).toHaveLength(21);
      }
    });
  },
);

test.each(["readable", "json"] as const)(
  "saved comparison CLI preserves opposing suite transitions in %s mode",
  async (mode) => {
    const baseline = savedEvidence();
    const current = savedEvidence();
    // 套件可因scope/清理等额外条件失败；overall相同也不能丢失套件变化。
    baseline.ok = current.ok = false;
    baseline.suites.diagnostics = false;
    current.suites.delivery = false;
    await withSavedReports(baseline, current, async (run) => {
      const result = await run(mode === "json");
      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      if (mode === "readable") {
        expect(result.stdout).toBe(
          [
            "Acceptance comparison",
            "Baseline overall: FAIL",
            "Current overall: FAIL",
            "Overall change: FAIL -> FAIL (UNCHANGED)",
            "",
            "Suites",
            "diagnostics: FAIL -> PASS (RECOVERED)",
            "delivery: PASS -> FAIL (REGRESSED)",
            "",
            "Checks: unchanged 21",
            "",
          ].join("\n"),
        );
      } else {
        expect(JSON.parse(result.stdout).outcomes.suites).toEqual({
          diagnostics: { before: false, after: true, change: "recovered" },
          delivery: { before: true, after: false, change: "regressed" },
        });
      }
    });
  },
);
