import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runAcceptanceReport } from "../src/acceptance-report.js";

const cli = fileURLToPath(
  new URL("../src/acceptance-compare.ts", import.meta.url),
);

function runCompare(cwd: string, ...args: string[]) {
  const output = Bun.spawnSync(
    [process.execPath, "--no-env-file", cli, ...args],
    {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    },
  );
  return {
    code: output.exitCode,
    stdout: output.stdout.toString(),
    stderr: output.stderr.toString(),
  };
}

test("compares saved acceptance summaries by check and preserves suite results", () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-"));
  try {
    const check = { suite: "diagnostics", name: "unpaid_challenge_matches" };
    const baseline = {
      schemaVersion: 2,
      scope: "local-simulation-only",
      ok: true,
      suites: { diagnostics: true, delivery: true },
      checks: [{ ...check, ok: true, reason: "passed" }],
    };
    const current = {
      ...baseline,
      ok: false,
      suites: { ...baseline.suites, diagnostics: false },
      checks: [
        { ...check, ok: false, reason: "assertion_failed" },
        {
          suite: "retries",
          name: "cached_success",
          ok: true,
          reason: "passed",
        },
      ],
    };
    writeFileSync(
      join(directory, "previous run.json"),
      "\uFEFF" + JSON.stringify(baseline),
    );
    writeFileSync(join(directory, "current.json"), JSON.stringify(current));

    const result = runCompare(
      directory,
      "previous run.json",
      "current.json",
      "--json",
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      baseline: { ok: true, suites: baseline.suites },
      current: { ok: false, suites: current.suites },
      outcomes: {
        overall: { before: true, after: false, change: "regressed" },
        suites: {
          diagnostics: { before: true, after: false, change: "regressed" },
          delivery: { before: true, after: true, change: "unchanged" },
        },
      },
      checks: [
        {
          ...check,
          change: "regressed",
          before: { ok: true, reason: "passed" },
          after: { ok: false, reason: "assertion_failed" },
        },
        {
          suite: "retries",
          name: "cached_success",
          change: "added",
          before: null,
          after: { ok: true, reason: "passed" },
        },
      ],
    });

    writeFileSync(join(directory, "current.json"), "{");
    const invalid = runCompare(directory, "previous run.json", "current.json");
    expect(invalid).toEqual({
      code: 1,
      stdout: "",
      stderr: "Current: Acceptance summary contains invalid JSON.\n",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("compare CLI exposes suite-level failures even when all checks pass", async () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-outcome-"));
  try {
    const baseline = await runAcceptanceReport();
    const current = {
      ...baseline,
      ok: false,
      suites: { ...baseline.suites, delivery: false },
    };
    writeFileSync(join(directory, "baseline.json"), JSON.stringify(baseline));
    writeFileSync(join(directory, "current.json"), JSON.stringify(current));

    const result = runCompare(
      directory,
      "baseline.json",
      "current.json",
      "--json",
    );
    expect(result.code).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.outcomes).toEqual({
      overall: { before: true, after: false, change: "regressed" },
      suites: {
        diagnostics: { before: true, after: true, change: "unchanged" },
        delivery: { before: true, after: false, change: "regressed" },
      },
    });
    expect(
      output.checks.every(
        (check: { change: string }) => check.change === "unchanged",
      ),
    ).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("compare CLI prints a concise human summary with changed check evidence", () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-human-"));
  try {
    const check = { suite: "diagnostics", name: "unpaid_challenge_matches" };
    const baseline = {
      schemaVersion: 2,
      scope: "local-simulation-only",
      ok: true,
      suites: { diagnostics: true, delivery: true },
      checks: [{ ...check, ok: true, reason: "passed" }],
    };
    const current = {
      ...baseline,
      ok: false,
      suites: { diagnostics: false, delivery: true },
      checks: [{ ...check, ok: false, reason: "assertion_failed" }],
    };
    writeFileSync(join(directory, "baseline.json"), JSON.stringify(baseline));
    writeFileSync(join(directory, "current.json"), JSON.stringify(current));

    const result = runCompare(directory, "baseline.json", "current.json");
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Baseline overall: PASS");
    expect(result.stdout).toContain("Current overall: FAIL");
    expect(result.stdout).toContain("Overall change: PASS -> FAIL (REGRESSED)");
    expect(result.stdout).toContain("diagnostics: PASS -> FAIL (REGRESSED)");
    expect(result.stdout).toContain("Checks: regressed 1");
    expect(result.stdout).toContain(
      "- diagnostics / unpaid_challenge_matches: regressed (PASS / passed -> FAIL / assertion_failed)",
    );
    expect(() => JSON.parse(result.stdout)).toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("compare CLI human output summarizes unchanged checks without listing each one", async () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-same-"));
  try {
    const baseline = await runAcceptanceReport();
    writeFileSync(join(directory, "baseline.json"), JSON.stringify(baseline));
    writeFileSync(join(directory, "current.json"), JSON.stringify(baseline));
    const result = runCompare(directory, "baseline.json", "current.json");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Checks: unchanged 21");
    expect(result.stdout).not.toContain("Changed checks");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("compare CLI escapes control characters only in human changed-check names", () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-escaped-"));
  try {
    const names = [
      "line\nfeed",
      "line\\nfeed",
      "carriage\rreturn",
      "crlf\r\npair",
      "line\u2028separator",
      "line\\u2028separator",
      "paragraph\u2029separator",
      "normal_name",
    ];
    const baseline = {
      schemaVersion: 2,
      scope: "local-simulation-only",
      ok: true,
      suites: { diagnostics: true, delivery: true },
      checks: names.map((name) => ({
        suite: "diagnostics",
        name,
        ok: true,
        reason: "passed",
      })),
    };
    const current = {
      ...baseline,
      ok: false,
      suites: { diagnostics: false, delivery: true },
      checks: baseline.checks.map((check) => ({
        ...check,
        ok: false,
        reason: "assertion_failed",
      })),
    };
    writeFileSync(join(directory, "baseline.json"), JSON.stringify(baseline));
    writeFileSync(join(directory, "current.json"), JSON.stringify(current));

    const human = runCompare(
      directory,
      "baseline.json",
      "current.json",
      "--fail-on-regression",
    );
    expect(human.code).toBe(2);
    expect(human.stdout).toContain("- diagnostics / line\\nfeed:");
    expect(human.stdout).toContain("- diagnostics / line\\\\nfeed:");
    expect(human.stdout).toContain("- diagnostics / carriage\\rreturn:");
    expect(human.stdout).toContain("- diagnostics / crlf\\r\\npair:");
    expect(human.stdout).toContain("- diagnostics / line\\u2028separator:");
    expect(human.stdout).toContain("- diagnostics / line\\\\u2028separator:");
    expect(human.stdout).toContain(
      "- diagnostics / paragraph\\u2029separator:",
    );
    expect(human.stdout).toContain("- diagnostics / normal_name:");
    expect(
      human.stdout.split("\n").filter((line) => line.includes("diagnostics /"))
        .length,
    ).toBe(names.length);
    expect(human.stdout).not.toContain("line\nfeed");
    expect(human.stdout).not.toContain("carriage\rreturn");

    const json = runCompare(
      directory,
      "baseline.json",
      "current.json",
      "--json",
    );
    expect(json.code).toBe(0);
    expect(
      JSON.parse(json.stdout)
        .checks.map((check: { name: string }) => check.name)
        .sort(),
    ).toEqual([...names].sort());
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CI mode distinguishes regressions from recovery, existing failures and input errors", () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-ci-"));
  try {
    const passing = {
      schemaVersion: 2,
      scope: "local-simulation-only",
      ok: true,
      suites: { diagnostics: true, delivery: true },
      checks: [
        {
          suite: "diagnostics",
          name: "unpaid_challenge_matches",
          ok: true,
          reason: "passed",
        },
      ],
    };
    const failedSuite = {
      ...passing,
      ok: false,
      suites: { diagnostics: false, delivery: true },
    };
    const failedCheck = {
      ...failedSuite,
      checks: failedSuite.checks.map((check) => ({
        ...check,
        ok: false,
        reason: "assertion_failed",
      })),
    };
    const bothFailed = {
      ...failedSuite,
      suites: { diagnostics: false, delivery: false },
    };
    for (const [path, summary] of Object.entries({
      passing,
      failedSuite,
      failedCheck,
      bothFailed,
    })) {
      writeFileSync(join(directory, path), JSON.stringify(summary));
    }
    const compare = (before: string, after: string) =>
      runCompare(directory, "--fail-on-regression", before, after, "--json");
    for (const [before, after] of [
      ["passing", "failedSuite"],
      ["failedSuite", "bothFailed"],
      ["failedSuite", "failedCheck"],
    ] as const) {
      const result = compare(before, after);
      expect(result.code).toBe(2);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        runCompare(directory, before, after, "--json").stdout,
      );
    }
    expect(compare("failedCheck", "passing").code).toBe(0);
    expect(compare("failedCheck", "failedCheck").code).toBe(0);
    expect(compare("passing", "passing").code).toBe(0);
    const strict = (after: string, ...flags: string[]) =>
      runCompare(
        directory,
        "failedCheck",
        after,
        "--require-current-pass",
        ...flags,
      );
    const persistent = strict("failedCheck", "--json");
    expect(persistent.code).toBe(2);
    expect(persistent.stdout).toBe(
      compare("failedCheck", "failedCheck").stdout,
    );
    expect(strict("passing").code).toBe(0);
    expect(strict("failedSuite").code).toBe(2);
    expect(strict("failedCheck", "--fail-on-regression").code).toBe(2);
    expect(strict("missing").code).toBe(1);
    const readable = runCompare(
      directory,
      "passing",
      "failedSuite",
      "--fail-on-regression",
    );
    expect(readable.code).toBe(2);
    expect(readable.stdout).toContain("diagnostics: PASS -> FAIL (REGRESSED)");
    for (const side of ["Baseline", "Current"]) {
      const invalid =
        side === "Baseline"
          ? compare("missing", "passing")
          : compare("passing", "missing");
      expect(invalid.code).toBe(1);
      expect(invalid.stdout).toBe("");
      expect(invalid.stderr).toContain(side);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CI can block removed checks even when both summaries pass", () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-removed-"));
  try {
    const check = {
      suite: "retries",
      name: "cached_success",
      ok: true,
      reason: "passed",
    };
    const passing = {
      schemaVersion: 2,
      scope: "local-simulation-only",
      ok: true,
      suites: { diagnostics: true, delivery: true },
    };
    for (const [file, checks] of Object.entries({
      before: [check],
      empty: [],
      moved: [{ ...check, suite: "delivery" }],
      duplicate: [check, check],
    })) {
      writeFileSync(
        join(directory, file),
        JSON.stringify({ ...passing, checks }),
      );
    }
    const flag = "--fail-on-removed";
    const defaults = runCompare(directory, "before", "empty", "--json");
    expect(defaults.code).toBe(0);
    const existing = ["--fail-on-regression", "--require-current-pass"];
    expect(
      runCompare(directory, "before", "empty", "--json", ...existing),
    ).toEqual(defaults);
    expect(
      runCompare(directory, "before", "empty", "--json", ...existing, flag),
    ).toEqual({ ...defaults, code: 2 });
    const moved = runCompare(directory, flag, "before", "moved");
    expect(moved.code).toBe(2);
    expect(moved.stdout).toContain("retries / cached_success: removed");
    expect(moved.stdout).toContain("delivery / cached_success: added");
    expect(runCompare(directory, "empty", "before", flag).code).toBe(0);
    expect(runCompare(directory, "before", "before", flag).code).toBe(0);
    const invalid = runCompare(directory, "before", "duplicate", flag);
    expect(invalid.code).toBe(1);
    expect(invalid.stdout).toBe("");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("compare help succeeds and an incomplete invocation fails", () => {
  const help = runCompare(tmpdir(), "--help");
  expect(help.code).toBe(0);
  expect(help.stdout).toContain("BASELINE_SUMMARY_JSON CURRENT_SUMMARY_JSON");
  expect(help.stdout).toContain("--json");
  expect(help.stdout).toContain("--require-current-pass");
  expect(help.stdout).toContain("--fail-on-removed");
  expect(help.stdout).toContain("-h");
  expect(help.stderr).toBe("");
  expect(runCompare(tmpdir(), "baseline.json").code).toBe(1);
});

test("compare CLI escapes non-line C0 and C1 control characters in human output", () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-control-"));
  try {
    const names = [
      "ansi\u001b[31mred\u001b[0mreset",
      "bell\u0007tone",
      "tab\there",
      "c1\u009bcsi",
      "del\u007fchar",
      "nul\u0000char",
      "normal_name",
    ];
    const baseline = {
      schemaVersion: 2,
      scope: "local-simulation-only",
      ok: true,
      suites: { diagnostics: true, delivery: true },
      checks: names.map((name) => ({
        suite: "diagnostics",
        name,
        ok: true,
        reason: "passed",
      })),
    };
    const current = {
      ...baseline,
      ok: false,
      suites: { diagnostics: false, delivery: true },
      checks: baseline.checks.map((check) => ({
        ...check,
        ok: false,
        reason: "assertion_failed",
      })),
    };
    writeFileSync(join(directory, "baseline.json"), JSON.stringify(baseline));
    writeFileSync(join(directory, "current.json"), JSON.stringify(current));

    const human = runCompare(
      directory,
      "baseline.json",
      "current.json",
      "--fail-on-regression",
    );
    expect(human.code).toBe(2);
    expect(human.stderr).toBe("");
    for (const escaped of [
      "ansi\\u001b[31mred\\u001b[0mreset",
      "bell\\u0007tone",
      "tab\\u0009here",
      "c1\\u009bcsi",
      "del\\u007fchar",
      "nul\\u0000char",
    ])
      expect(human.stdout).toContain(`- diagnostics / ${escaped}:`);
    expect(human.stdout).toContain("- diagnostics / normal_name:");
    for (const raw of ["\u001b", "\u0007", "\t", "\u009b", "\u007f", "\u0000"])
      expect(human.stdout).not.toContain(raw);

    const json = runCompare(
      directory,
      "baseline.json",
      "current.json",
      "--json",
    );
    expect(json.code).toBe(0);
    expect(
      JSON.parse(json.stdout)
        .checks.map((check: { name: string }) => check.name)
        .sort(),
    ).toEqual([...names].sort());
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("lone -h aliases compare help without changing mixed arguments", () => {
  const help = runCompare(tmpdir(), "--help");
  const short = runCompare(tmpdir(), "-h");
  expect(short).toEqual(help);
  expect(short.stdout).not.toContain("Acceptance comparison");

  const mixed = runCompare(tmpdir(), "-h", "--json");
  expect(mixed.code).toBe(1);
  expect(mixed.stdout).toBe("");
  expect(mixed.stderr).toContain("Usage:");
});

test("compare accepts a file named -h in either summary path position", () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-h-"));
  try {
    const baseline = {
      schemaVersion: 2,
      scope: "local-simulation-only",
      ok: true,
      suites: { diagnostics: true, delivery: true },
      checks: [
        {
          suite: "diagnostics",
          name: "unpaid_challenge_matches",
          ok: true,
          reason: "passed",
        },
      ],
    };
    writeFileSync(join(directory, "-h"), JSON.stringify(baseline));
    writeFileSync(join(directory, "current.json"), JSON.stringify(baseline));

    const baselinePath = runCompare(directory, "-h", "current.json", "--json");
    expect(baselinePath.code).toBe(0);
    expect(baselinePath.stderr).toBe("");
    expect(JSON.parse(baselinePath.stdout).baseline.ok).toBe(true);

    writeFileSync(join(directory, "baseline.json"), JSON.stringify(baseline));
    writeFileSync(join(directory, "-h"), JSON.stringify(baseline));
    const currentPath = runCompare(directory, "baseline.json", "-h", "--json");
    expect(currentPath.code).toBe(0);
    expect(currentPath.stderr).toBe("");
    expect(JSON.parse(currentPath.stdout).current.ok).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
