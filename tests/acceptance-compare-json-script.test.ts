import { afterEach, expect, test } from "bun:test";
import { dirname, join, relative, sep } from "node:path";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    // 只清理本例创建的目录，不删除依赖或调用方的报告。
    expect(dirname(directory)).toBe(join(root, "node_modules"));
    rmSync(directory, { recursive: true, force: true });
  }
});

function reports() {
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
  const baseline = {
    schemaVersion: 2,
    scope: "local-simulation-only",
    ok: true,
    suites: { diagnostics: true, delivery: true },
    checks: Object.entries(names).flatMap(([suite, entries]) =>
      entries.map((name) => ({ suite, name, ok: true, reason: "passed" })),
    ),
  };
  const current = structuredClone(baseline);
  current.ok = false;
  current.suites.diagnostics = false;
  current.checks[0]!.ok = false;
  current.checks[0]!.reason = "assertion_failed";
  return { baseline, current };
}

function inputs(malformed = false) {
  // 使用完整合成清单，不运行诊断套件；相对文件名将范围限定为 npm 参数转发。
  const directory = mkdtempSync(
    join(root, "node_modules", ".kite-compare-json-"),
  );
  directories.push(directory);
  const files = [
    join(directory, "baseline.json"),
    join(directory, "current.json"),
  ];
  const { baseline, current } = reports();
  writeFileSync(files[0]!, JSON.stringify(baseline));
  writeFileSync(files[1]!, malformed ? "{" : JSON.stringify(current));
  return {
    files,
    arguments: files.map((path) => relative(root, path).split(sep).join("/")),
    bytes: files.map((path) => readFileSync(path)),
    baseline,
    current,
  };
}

function runScript(script: string, args: string[]) {
  const node = Bun.which("node");
  const npm = Bun.which(process.platform === "win32" ? "npm.cmd" : "npm");
  if (!node || !npm)
    throw new Error(
      "Node.js and npm are required for script regression tests.",
    );
  const npmCli =
    process.platform === "win32"
      ? join(dirname(npm), "node_modules", "npm", "bin", "npm-cli.js")
      : realpathSync(npm);
  // 执行真正的 npm 入口及其原构建步骤，不用脚本文本匹配代替运行结果。
  const result = Bun.spawnSync(
    [node, npmCli, "run", "--silent", script, "--", ...args],
    { cwd: root, stdout: "pipe", stderr: "pipe", timeout: 5000 },
  );
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

test("the JSON npm entrypoint emits only the complete machine-readable comparison", () => {
  const input = inputs();
  const result = runScript("acceptance:compare:json", input.arguments);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  const output = JSON.parse(result.stdout);
  expect(output.baseline).toEqual({ ok: true, suites: input.baseline.suites });
  expect(output.current).toEqual({ ok: false, suites: input.current.suites });
  expect(output.outcomes).toEqual({
    overall: { before: true, after: false, change: "regressed" },
    suites: {
      diagnostics: { before: true, after: false, change: "regressed" },
      delivery: { before: true, after: true, change: "unchanged" },
    },
  });
  expect(output.checks).toHaveLength(21);
  const changed = output.checks.filter(
    (check: { change: string }) => check.change !== "unchanged",
  );
  expect(changed).toEqual([
    {
      suite: "diagnostics",
      name: "valid_configuration",
      change: "regressed",
      before: { ok: true, reason: "passed" },
      after: { ok: false, reason: "assertion_failed" },
    },
  ]);
  expect(result.stdout.endsWith("\n")).toBe(true);
  expect(input.files.map((path) => readFileSync(path))).toEqual(input.bytes);
});

test("the ordinary npm entrypoint retains the readable default", () => {
  const input = inputs();
  const result = runScript("acceptance:compare", input.arguments);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toStartWith("Acceptance comparison\n");
  expect(result.stdout).toContain("Overall change: PASS -> FAIL (REGRESSED)");
  expect(result.stdout).toContain("Checks: regressed 1, unchanged 20");
  expect(result.stdout).toContain(
    "- diagnostics / valid_configuration: regressed (PASS / passed -> FAIL / assertion_failed)",
  );
  expect(() => JSON.parse(result.stdout)).toThrow();
  expect(input.files.map((path) => readFileSync(path))).toEqual(input.bytes);
});

test("the JSON npm entrypoint separates input diagnostics from stdout", () => {
  const input = inputs(true);
  const result = runScript("acceptance:compare:json", input.arguments);
  expect(result).toEqual({
    code: 1,
    stdout: "",
    stderr: "Current: Acceptance summary contains invalid JSON.\n",
  });
  expect(input.files.map((path) => readFileSync(path))).toEqual(input.bytes);
});
