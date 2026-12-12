import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(
  new URL("../src/acceptance-compare.ts", import.meta.url),
);
const checks = {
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
// 完整schema-2标准样本兼容已认领的严格语义校验；额外中文备注仅验证UTF-8读取。
const valid = {
  schemaVersion: 2,
  scope: "local-simulation-only",
  ok: true,
  suites: { diagnostics: true, delivery: true },
  note: '归档:检查|一\n"二"',
  checks: Object.entries(checks).flatMap(([suite, names]) =>
    names.map((name) => ({ suite, name, ok: true, reason: "passed" })),
  ),
};

function withArchives(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "kite-compare-archives-"));
  try {
    run(directory);
  } finally {
    // 只清理本例新建的临时目录，不触碰调用者已有的报告。
    rmSync(directory, { recursive: true, force: true });
  }
}

function compare(directory: string, baseline: string, current: string) {
  const output = Bun.spawnSync(
    [process.execPath, "--no-env-file", cli, baseline, current],
    { cwd: directory, stdout: "pipe", stderr: "pipe", timeout: 5000 },
  );
  return {
    code: output.exitCode,
    stdout: output.stdout.toString(),
    stderr: output.stderr.toString(),
  };
}

function writePair(
  directory: string,
  baseline: Uint8Array,
  current: Uint8Array,
) {
  const paths = ["基准 报告.json", "当前 报告.json"] as const;
  writeFileSync(join(directory, paths[0]), baseline);
  writeFileSync(join(directory, paths[1]), current);
  return paths;
}

function expectPreserved(
  directory: string,
  paths: readonly string[],
  bytes: readonly Uint8Array[],
) {
  // 成功与失败都逐字节复核输入，不能把有损解码或报告重写当成正常比较。
  paths.forEach((path, index) =>
    expect(readFileSync(join(directory, path))).toEqual(
      Buffer.from(bytes[index]!),
    ),
  );
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8");

test("archived comparison retains UTF-8 archives, a BOM on either input and original bytes", () => {
  withArchives((directory) => {
    const bytes = [
      Buffer.from("\uFEFF" + JSON.stringify(valid)),
      Buffer.from("\uFEFF" + JSON.stringify(valid)),
    ];
    const paths = writePair(directory, bytes[0]!, bytes[1]!);
    const result = compare(directory, ...paths);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout);
    expect(output.baseline).toEqual({ ok: true, suites: valid.suites });
    expect(output.current).toEqual(output.baseline);
    expect(output.outcomes).toEqual({
      overall: { before: true, after: true, change: "unchanged" },
      suites: {
        diagnostics: { before: true, after: true, change: "unchanged" },
        delivery: { before: true, after: true, change: "unchanged" },
      },
    });
    expect(output.checks).toHaveLength(21);
    for (const check of valid.checks) {
      expect(output.checks).toContainEqual({
        suite: check.suite,
        name: check.name,
        change: "unchanged",
        before: { ok: true, reason: "passed" },
        after: { ok: true, reason: "passed" },
      });
    }
    expectPreserved(directory, paths, bytes);
  });
});

test("malformed UTF-8 is rejected on the correct side without replacement or file changes", () => {
  withArchives((directory) => {
    // JSON引号内的孤立字节：宽松解码会变成仍可解析的替代字符。
    const encoded = encode(valid);
    const name = Buffer.from(JSON.stringify(valid.note));
    const at = encoded.indexOf(name);
    expect(at).toBeGreaterThan(0);
    const malformed = Buffer.concat([
      encoded.subarray(0, at + 1),
      Buffer.from([0xc3, 0x28]),
      encoded.subarray(at + name.length - 1),
    ]);
    for (const side of [0, 1] as const) {
      const bytes = [encode(valid), encode(valid)];
      bytes[side] = malformed;
      const paths = writePair(directory, bytes[0]!, bytes[1]!);
      expect(compare(directory, ...paths)).toEqual({
        code: 1,
        stdout: "",
        stderr: `${side === 0 ? "Baseline" : "Current"} summary could not be read as UTF-8.\n`,
      });
      expectPreserved(directory, paths, bytes);
    }
  });
});

test("missing files and directory inputs are reported by side without partial JSON", () => {
  withArchives((directory) => {
    const good = "有效.json";
    const bytes = encode(valid);
    writeFileSync(join(directory, good), bytes);
    for (const bad of ["missing.json", "."]) {
      for (const side of [0, 1] as const) {
        const paths = side === 0 ? [bad, good] : [good, bad];
        expect(compare(directory, paths[0]!, paths[1]!)).toEqual({
          code: 1,
          stdout: "",
          stderr: `${side === 0 ? "Baseline" : "Current"} summary could not be read as UTF-8.\n`,
        });
        expect(readFileSync(join(directory, good))).toEqual(bytes);
      }
    }
  });
});

const cases = [
  ["{", "contains invalid JSON."],
  ["[]", "must be a JSON object."],
  [JSON.stringify({ ...valid, schemaVersion: 1 }), "requires schemaVersion 2."],
  [
    JSON.stringify({ ...valid, scope: "other" }),
    "requires local-simulation-only scope.",
  ],
  [JSON.stringify({ ...valid, ok: "true" }), "requires a boolean ok field."],
  [
    JSON.stringify({ ...valid, suites: { diagnostics: true } }),
    "requires boolean diagnostics and delivery suite results.",
  ],
  [JSON.stringify({ ...valid, checks: null }), "requires a checks array."],
  [
    JSON.stringify({ ...valid, checks: [null] }),
    "checks[0] must be an object.",
  ],
  [
    JSON.stringify({
      ...valid,
      checks: [{ ...valid.checks[0], reason: "unknown" }],
    }),
    "checks[0] requires a known suite, nonempty name, boolean ok and known reason.",
  ],
] as const;
for (const [text, detail] of cases) {
  // 每个输入边界单独报告，避免整组子进程共用一次5秒测试预算。
  test(`UTF-8 archive errors retain side-specific diagnostics: ${detail}`, () => {
    withArchives((directory) => {
      for (const side of [0, 1] as const) {
        const bytes = [encode(valid), encode(valid)];
        bytes[side] = Buffer.from(text);
        const paths = writePair(directory, bytes[0]!, bytes[1]!);
        expect(compare(directory, ...paths)).toEqual({
          code: 1,
          stdout: "",
          stderr: `${side === 0 ? "Baseline" : "Current"}: Acceptance summary ${detail}\n`,
        });
        expectPreserved(directory, paths, bytes);
      }
    });
  });
}

test("baseline parse failure wins over an unreadable current archive", () => {
  withArchives((directory) => {
    const path = "invalid-baseline.json";
    const bytes = Buffer.from("{");
    writeFileSync(join(directory, path), bytes);
    expect(compare(directory, path, "missing-current.json")).toEqual({
      code: 1,
      stdout: "",
      stderr: "Baseline: Acceptance summary contains invalid JSON.\n",
    });
    expect(readFileSync(join(directory, path))).toEqual(bytes);
  });
});
