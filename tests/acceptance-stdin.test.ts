import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { summarizeAcceptance } from "../src/acceptance-report.js";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";
import { runLocalAcceptance } from "../src/local-acceptance.js";

function cli(
  entry: string,
  args: string[],
  input: string | Buffer,
  cwd: string,
) {
  const path = fileURLToPath(new URL(`../src/${entry}.ts`, import.meta.url));
  return Bun.spawnSync([process.execPath, path, ...args], {
    cwd,
    stdin: typeof input === "string" ? Buffer.from(input, "utf8") : input,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 5000,
  });
}

test("acceptance CLIs reject malformed UTF-8 on stdin before parsing JSON", () => {
  const malformed = Buffer.concat([
    Buffer.from('{"note":"'),
    Buffer.from([0xff]),
    Buffer.from('"}'),
  ]);
  for (const [entry, args, message] of [
    [
      "acceptance-report",
      ["--from-reports", "-", "delivery.json"],
      "Local acceptance report could not be read as UTF-8 JSON.",
    ],
    [
      "acceptance-compare",
      ["-", "current.json"],
      "Baseline summary could not be read as UTF-8.",
    ],
  ] as const) {
    const result = cli(entry, [...args, "--json"], malformed, tmpdir());
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString().trim()).toBe(message);
  }
});

test("the report and comparison CLIs read either one of their inputs from stdin", async () => {
  const directory = mkdtempSync(join(tmpdir(), "kite-stdin-"));
  try {
    const local = await runLocalAcceptance();
    const delivery = await runDeliveryAcceptance();
    const summary = summarizeAcceptance(local, delivery);
    expect(summary.ok).toBe(true);
    writeFileSync(join(directory, "local.json"), JSON.stringify(local));
    writeFileSync(join(directory, "delivery.json"), JSON.stringify(delivery));
    writeFileSync(join(directory, "baseline.json"), JSON.stringify(summary));
    for (const [paths, input] of [
      [["-", "delivery.json"], local],
      [["local.json", "-"], delivery],
    ] as const) {
      const result = cli(
        "acceptance-report",
        ["--from-reports", ...paths, "--json"],
        JSON.stringify(input),
        directory,
      );
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString())).toEqual(summary);
    }
    for (const paths of [
      ["baseline.json", "-"],
      ["-", "baseline.json"],
    ]) {
      const result = cli(
        "acceptance-compare",
        [...paths, "--json", "--require-current-pass"],
        `\uFEFF${JSON.stringify(summary)}`,
        directory,
      );
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      const compare = JSON.parse(result.stdout.toString());
      expect(compare.checks).toHaveLength(21);
      expect(
        compare.checks.every(
          (row: { change: string }) => row.change === "unchanged",
        ),
      ).toBe(true);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  ["acceptance-report", ["--from-reports", "-", "-"]],
  ["acceptance-compare", ["-", "-"]],
] as const)("%s rejects two stdin operands", (entry, args) => {
  const result = cli(entry, [...args, "--json"], "{}", process.cwd());
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain(
    "Only one input can read from stdin",
  );
  expect(result.stdout.toString()).toBe("");
});
