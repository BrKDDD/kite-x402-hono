import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Run from the consumer directory so the CLI comes from the installed tarball.
const cli = "node_modules/kite-x402-hono/dist/acceptance-compare.js";
const [baseline, installed] = process.argv.slice(2);

function compare(before, after, expectedCode) {
  const result = spawnSync(
    "bun",
    [cli, before, after, "--json", "--fail-on-regression"],
    { encoding: "utf8", timeout: 15000 },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, expectedCode, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

const comparison = compare(baseline, installed, 0);
assert.equal(comparison.baseline.ok, true);
assert.equal(comparison.current.ok, true);
assert.equal(comparison.checks.length, 21);
assert.ok(comparison.checks.every((check) => check.change === "unchanged"));

const sample = JSON.parse(readFileSync(installed, "utf8"));
const challenge = sample.checks.find(
  (check) =>
    check.suite === "diagnostics" && check.name === "unpaid_challenge_matches",
);
assert.ok(challenge, "Missing unpaid challenge check in installed summary");
sample.ok = false;
sample.suites.diagnostics = false;
challenge.ok = false;
challenge.reason = "assertion_failed";

const directory = mkdtempSync(join(tmpdir(), "kite-packed-"));
try {
  const failed = join(directory, "simulated regression.json");
  writeFileSync(failed, JSON.stringify(sample));
  const regression = compare(installed, failed, 2);
  const recovery = compare(failed, installed, 0);
  for (const [report, change] of [
    [regression, "regressed"],
    [recovery, "recovered"],
  ]) {
    assert.equal(report.outcomes.overall.change, change);
    assert.equal(report.outcomes.suites.diagnostics.change, change);
    assert.equal(report.outcomes.suites.delivery.change, "unchanged");
    const changed = report.checks.filter(
      (check) => check.change !== "unchanged",
    );
    assert.equal(changed.length, 1);
    assert.equal(changed[0].name, challenge.name);
    assert.equal(changed[0].suite, challenge.suite);
    assert.equal(changed[0].change, change);
  }
  console.log(
    "Packed CLI verified 21 unchanged checks, a regression and recovery.",
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
