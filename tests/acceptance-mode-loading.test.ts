import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const sourceDirectory = fileURLToPath(new URL("../src/", import.meta.url));
const extension = ".ts";
const marker = "acceptance runtime must remain unloaded";
let gateway: string;
let suites: string;
beforeAll(() => {
  gateway = mkdtempSync(join(tmpdir(), "kite-acceptance-gateway-"));
  suites = mkdtempSync(join(tmpdir(), "kite-acceptance-suites-"));
  cpSync(sourceDirectory, gateway, { recursive: true });
  // 只替换网关模块；保留实际参数解析和所有不依赖网关的模块。
  writeFileSync(
    join(gateway, `app${extension}`),
    `throw new Error(${JSON.stringify(marker)}); export const createApp = () => {};`,
  );
  copyFileSync(
    join(sourceDirectory, `acceptance-report${extension}`),
    join(suites, `acceptance-report${extension}`),
  );
  for (const [name, exported] of [
    ["local-acceptance", "runLocalAcceptance"],
    ["delivery-acceptance", "runDeliveryAcceptance"],
  ]) {
    // 离线报告不应求值任何验收套件；实际运行模式必须保留失败的诊断结果。
    writeFileSync(
      join(suites, `${name}${extension}`),
      `throw new Error(${JSON.stringify(marker)}); export const ${exported} = () => {};`,
    );
  }
});
afterAll(() => {
  for (const directory of [gateway, suites]) {
    const target = resolve(directory);
    if (!target.startsWith(resolve(tmpdir()) + sep))
      throw new Error("Unexpected fixture path");
    rmSync(target, { recursive: true, force: true });
  }
});
function run(directory: string, entrypoint: string, args: string[]) {
  const result = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      join(directory, `${entrypoint}${extension}`),
      ...args,
    ],
    { cwd: directory, stdout: "pipe", stderr: "pipe" },
  );
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}
for (const entrypoint of [
  "local-acceptance",
  "delivery-acceptance",
  "acceptance-report",
]) {
  test(`${entrypoint} help does not evaluate the gateway`, () => {
    const result = run(gateway, entrypoint, ["--help"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toStartWith(`Usage: bun dist/${entrypoint}.js`);
    expect(result.stderr).toBe("");
  });
  test(`${entrypoint} invalid arguments do not evaluate the gateway`, () => {
    const result = run(gateway, entrypoint, ["--unknown"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toStartWith(`Usage: bun dist/${entrypoint}.js`);
    expect(result.stderr).not.toContain(marker);
  });
}
function savedReports(failing = false) {
  const diagnostics = [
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
  ];
  const local = {
    ok: !failing,
    scope: "local-simulation-only",
    checks: diagnostics.map((name) => ({
      name,
      ok: !(failing && name === "valid_configuration"),
    })),
    paymentCalls: { verify: 0, upstream: 0, settle: 0 },
  };
  const delivery = {
    ok: true,
    scope: "simulated-delivery-only",
    cleanupFailures: [],
    scenarios: [
      "unpaid",
      "invalid_payment",
      "success",
      "upstream_failure",
      "settlement_refused",
    ].map((name) => ({ name, ok: true })),
    retries: ["cached_success", "upstream_recovery", "refused_nonce"].map(
      (name) => ({ name, ok: true }),
    ),
  };
  const paths = [join(suites, "local.json"), join(suites, "delivery.json")];
  writeFileSync(paths[0]!, JSON.stringify(local));
  writeFileSync(paths[1]!, JSON.stringify(delivery));
  return paths;
}
test("saved report success does not evaluate either suite", () => {
  const result = run(suites, "acceptance-report", [
    "--from-reports",
    ...savedReports(),
    "--json",
  ]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: true,
    suites: { diagnostics: true, delivery: true },
  });
  expect(result.stderr).toBe("");
});
test("saved report failure preserves the verdict without loading suites", () => {
  const result = run(suites, "acceptance-report", [
    "--from-reports",
    ...savedReports(true),
    "--json",
  ]);
  expect(result.code).toBe(1);
  const report = JSON.parse(result.stdout);
  expect(report.suites).toEqual({ diagnostics: false, delivery: true });
  expect(report.checks).toContainEqual({
    suite: "diagnostics",
    name: "valid_configuration",
    ok: false,
    reason: "assertion_failed",
  });
  expect(result.stderr).toBe("");
});
test("malformed saved JSON retains the fixed safe error without loading suites", () => {
  const paths = savedReports();
  writeFileSync(paths[0]!, "invalid SECRET JSON");
  const result = run(suites, "acceptance-report", ["--from-reports", ...paths]);
  expect(result).toEqual({
    code: 1,
    stdout: "",
    stderr: "Could not read the saved acceptance reports as JSON.\n",
  });
});
test("missing saved-report argument is rejected without loading suites", () => {
  const result = run(suites, "acceptance-report", [
    "--from-reports",
    "local.json",
  ]);
  expect(result.code).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toStartWith("Usage: bun dist/acceptance-report.js");
  expect(result.stderr).not.toContain(marker);
});
for (const entrypoint of ["local-acceptance", "delivery-acceptance"]) {
  test(`${entrypoint} execution still requires the real gateway module`, () => {
    const result = run(gateway, entrypoint, ["--json"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(marker);
    expect(result.stdout).toBe("");
  });
}
test("live report still evaluates suites and safely records import rejection", () => {
  const result = run(suites, "acceptance-report", ["--json"]);
  expect(result.code).toBe(1);
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({
    ok: false,
    suites: { diagnostics: false, delivery: false },
  });
  expect(report.checks).toHaveLength(21);
  expect(
    report.checks.every(
      (check: { reason: string }) => check.reason === "missing",
    ),
  ).toBe(true);
  expect(result.stdout + result.stderr).not.toContain(marker);
  expect(result.stderr).toBe("");
});
