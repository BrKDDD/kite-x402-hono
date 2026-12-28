import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Run in the clean consumer directory, reading the source CI job's archives.
const cli = "node_modules/kite-x402-hono/dist/acceptance-report.js";
const reports = process.argv[2];
const local = join(reports, "local-acceptance.json");
const delivery = join(reports, "delivery-acceptance.json");
const expected = JSON.parse(
  readFileSync(join(reports, "acceptance-summary.json"), "utf8"),
);
assert.equal(expected.ok, true);

function summarize(paths, input, status, message = "") {
  const result = spawnSync("bun", [cli, "--from-reports", ...paths, "--json"], {
    input,
    encoding: "utf8",
    timeout: 15000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, status, result.stderr || result.stdout);
  assert.equal(result.stderr.trim(), message);
  if (message) {
    assert.equal(result.stdout, "");
    return;
  }
  return JSON.parse(result.stdout);
}

// A malformed byte inside a JSON string must not be silently replaced.
const invalid = Buffer.concat([
  Buffer.from('{"note":"'),
  Buffer.from([0xff]),
  Buffer.from('"}'),
]);
for (const [paths, file, suite] of [
  [["-", delivery], local, "Local"],
  [[local, "-"], delivery, "Delivery"],
]) {
  assert.deepEqual(summarize(paths, readFileSync(file), 0), expected);
  summarize(
    paths,
    invalid,
    1,
    `${suite} acceptance report could not be read as UTF-8 JSON.`,
  );
}
summarize(["-", "-"], "", 1, "Only one input can read from stdin.");

// Readable but contradictory evidence should still produce a useful summary.
const diagnostic = JSON.parse(readFileSync(local, "utf8"));
assert.equal(diagnostic.paymentCalls.settle, 0);
diagnostic.paymentCalls.settle = 1;
const failed = summarize(["-", delivery], JSON.stringify(diagnostic), 1);
assert.equal(failed.ok, false);
assert.deepEqual(failed.suites, { diagnostics: false, delivery: true });
assert.deepEqual(
  failed.checks.filter((check) => !check.ok),
  [
    {
      suite: "diagnostics",
      name: "no_payment_operations",
      ok: false,
      reason: "assertion_failed",
    },
  ],
);
console.log(
  "Packed report CLI verified both stdin positions, input errors and payment isolation.",
);
