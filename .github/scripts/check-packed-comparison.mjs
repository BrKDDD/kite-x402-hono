import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Run from the consumer directory so the CLI comes from the installed tarball.
const cli = "node_modules/kite-x402-hono/dist/acceptance-compare.js";
const [baseline, installed] = process.argv.slice(2);

const regressionFlag = "--fail-on-regression";
const currentFlag = "--require-current-pass";

function compare(before, after, expectedCode, flags = [regressionFlag], input) {
  const result = spawnSync("bun", [cli, before, after, "--json", ...flags], {
    input,
    encoding: "utf8",
    timeout: 15000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, expectedCode, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

const removalFlag = "--fail-on-removed";
const comparison = compare(baseline, installed, 0, [
  regressionFlag,
  removalFlag,
]);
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
// Simulate a dropped payment challenge while every remaining check is green.
const partial = JSON.stringify({
  ...sample,
  checks: sample.checks.filter((check) => check !== challenge),
});
const dropped = compare(installed, "-", 2, [removalFlag], partial);
assert.equal(dropped.current.ok, true);
assert.deepEqual(
  dropped.checks
    .filter((check) => check.change === "removed")
    .map((check) => [check.suite, check.name]),
  [[challenge.suite, challenge.name]],
);
assert.deepEqual(
  compare(installed, "-", 0, [regressionFlag, currentFlag], partial),
  dropped,
);
compare("-", installed, 0, [removalFlag], partial);
sample.ok = false;
sample.suites.diagnostics = false;
challenge.ok = false;
challenge.reason = "assertion_failed";

const directory = mkdtempSync(join(tmpdir(), "kite-packed-"));
try {
  const failed = join(directory, "simulated regression.json");
  writeFileSync(failed, JSON.stringify(sample));
  const regression = compare(installed, failed, 2);
  assert.deepEqual(
    compare(installed, "-", 2, [regressionFlag], readFileSync(failed)),
    regression,
  );
  assert.deepEqual(
    compare("-", failed, 2, [currentFlag], readFileSync(installed)),
    regression,
  );
  const recovery = compare(failed, installed, 0);
  // A repeated failure has no new regression, but still blocks a strict release.
  const persistent = compare(failed, failed, 0);
  assert.equal(persistent.current.ok, false);
  assert.equal(persistent.outcomes.overall.change, "unchanged");
  assert.deepEqual(compare(failed, failed, 0, []), persistent);
  for (const flags of [[currentFlag], [regressionFlag, currentFlag]]) {
    assert.deepEqual(compare(failed, failed, 2, flags), persistent);
    assert.deepEqual(compare(failed, installed, 0, flags), recovery);
  }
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
    "Packed CLI verified 21 unchanged checks, removal, regression, persistent failure and recovery under CI rules.",
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
