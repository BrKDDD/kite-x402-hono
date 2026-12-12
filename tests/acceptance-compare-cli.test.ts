import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

    const result = runCompare(directory, "previous run.json", "current.json");
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      baseline: { ok: true, suites: baseline.suites },
      current: { ok: false, suites: current.suites },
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

test("compare help succeeds and an incomplete invocation fails", () => {
  const help = runCompare(tmpdir(), "--help");
  expect(help.code).toBe(0);
  expect(help.stdout).toContain("BASELINE_SUMMARY_JSON CURRENT_SUMMARY_JSON");
  expect(help.stderr).toBe("");
  expect(runCompare(tmpdir(), "baseline.json").code).toBe(1);
});
