import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runLocalAcceptance } from "../src/local-acceptance.js";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";

function runCliAt(cwd: string, name: string, ...args: string[]) {
  const entrypoint = fileURLToPath(
    new URL(`../src/${name}.ts`, import.meta.url),
  );
  return Bun.spawnSync([process.execPath, entrypoint, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
}

function runCli(name: string, ...args: string[]) {
  return runCliAt(process.cwd(), name, ...args);
}

test.each([
  ["local-acceptance", "Kite testnet diagnostics"],
  ["delivery-acceptance", "simulated payment delivery"],
  ["acceptance-report", "shareable Markdown summary"],
])(
  "%s supports help and keeps invalid arguments as errors",
  (entrypoint, description) => {
    const help = runCli(entrypoint, "--help");
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toStartWith(
      `Usage: bun dist/${entrypoint}.js [--json | --help | -h]\n`,
    );
    expect(help.stdout.toString()).toContain(description);
    expect(help.stdout.toString()).toContain("--json  Print");
    expect(help.stderr.toString()).toBe("");

    const shortHelp = runCli(entrypoint, "-h");
    expect(shortHelp.exitCode).toBe(0);
    expect(shortHelp.stdout.toString()).toBe(help.stdout.toString());
    expect(shortHelp.stderr.toString()).toBe("");

    const invalid = runCli(entrypoint, "--unknown");
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stdout.toString()).toBe("");
    expect(invalid.stderr.toString()).toContain(
      `Usage: bun dist/${entrypoint}.js`,
    );
  },
);

test("the report CLI summarizes saved assertions and preserves their verdict", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kite-acceptance-"));
  try {
    const localPath = join(directory, "local.json");
    const deliveryPath = join(directory, "delivery.json");
    const [local, delivery] = await Promise.all([
      runLocalAcceptance(),
      runDeliveryAcceptance(),
    ]);
    await Bun.write(localPath, JSON.stringify(local));
    await Bun.write(deliveryPath, JSON.stringify(delivery));
    const args = ["--from-reports", localPath, deliveryPath];
    const success = runCli("acceptance-report", ...args);
    expect(success.exitCode).toBe(0);
    expect(success.stdout.toString()).toContain("Result: PASS");

    for (const [localBom, deliveryBom] of [
      [true, false],
      [false, true],
      [true, true],
    ]) {
      await Bun.write(
        localPath,
        (localBom ? "\uFEFF" : "") + JSON.stringify(local),
      );
      await Bun.write(
        deliveryPath,
        (deliveryBom ? "\uFEFF" : "") + JSON.stringify(delivery),
      );
      const replay = runCli("acceptance-report", ...args);
      expect(replay.exitCode).toBe(0);
      expect(replay.stdout.toString()).toBe(success.stdout.toString());
    }

    const failing = "valid_configuration";
    await Bun.write(
      localPath,
      JSON.stringify({
        ...local,
        checks: local.checks.map((c) =>
          c.name === failing ? { ...c, ok: false } : c,
        ),
      }),
    );
    const failure = runCli("acceptance-report", ...args, "--json");
    const summary = JSON.parse(failure.stdout.toString());
    expect(failure.exitCode).toBe(1);
    expect(summary.suites).toEqual({ diagnostics: false, delivery: true });
    expect(summary.checks).toContainEqual({
      suite: "diagnostics",
      name: failing,
      ok: false,
      reason: "assertion_failed",
    });

    for (const invalid of [
      "incomplete JSON",
      "\uFEFF\uFEFF" + JSON.stringify(delivery),
    ]) {
      await Bun.write(deliveryPath, invalid);
      const malformed = runCli("acceptance-report", ...args);
      expect(malformed.exitCode).toBe(1);
      expect(malformed.stderr.toString()).toBe(
        "Delivery acceptance report could not be read as UTF-8 JSON.\n",
      );
      expect(malformed.stdout.toString()).toBe("");
    }
    const missingArgument = runCli(
      "acceptance-report",
      "--from-reports",
      localPath,
    );
    expect(missingArgument.exitCode).toBe(1);
    expect(missingArgument.stderr.toString()).toContain("Usage:");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("report CLI keeps mixed -h arguments unchanged", () => {
  const mixed = runCli("acceptance-report", "-h", "--json");
  expect(mixed.exitCode).toBe(1);
  expect(mixed.stdout.toString()).toBe("");
  expect(mixed.stderr.toString()).toContain("Usage:");
}, 30000);

test("report CLI keeps --help equivalent in supported mixed argument forms", () => {
  const help = runCli("acceptance-report", "--help");
  for (const args of [
    ["--help", "--json"],
    ["--json", "--help"],
    ["--help", "--help"],
  ] as const) {
    const result = runCli("acceptance-report", ...args);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe(help.stdout.toString());
    expect(result.stderr.toString()).toBe("");
  }

  const unsupported = runCli("acceptance-report", "--help", "--unknown");
  expect(unsupported.exitCode).toBe(1);
  expect(unsupported.stdout.toString()).toBe("");
  expect(unsupported.stderr.toString()).toContain("Usage:");
}, 30000);

test("report CLI accepts a file named -h in either --from-reports path position", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kite-report-h-"));
  try {
    const [local, delivery] = await Promise.all([
      runLocalAcceptance(),
      runDeliveryAcceptance(),
    ]);
    const localJson = JSON.stringify(local);
    const deliveryJson = JSON.stringify(delivery);

    await Bun.write(join(directory, "-h"), localJson);
    await Bun.write(join(directory, "delivery.json"), deliveryJson);
    const localPath = runCliAt(
      directory,
      "acceptance-report",
      "--from-reports",
      "-h",
      "delivery.json",
      "--json",
    );
    expect(localPath.exitCode).toBe(0);
    expect(localPath.stderr.toString()).toBe("");
    expect(JSON.parse(localPath.stdout.toString()).ok).toBe(true);

    await Bun.write(join(directory, "local.json"), localJson);
    await Bun.write(join(directory, "-h"), deliveryJson);
    const deliveryPath = runCliAt(
      directory,
      "acceptance-report",
      "--from-reports",
      "local.json",
      "-h",
      "--json",
    );
    expect(deliveryPath.exitCode).toBe(0);
    expect(deliveryPath.stderr.toString()).toBe("");
    expect(JSON.parse(deliveryPath.stdout.toString()).ok).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30000);
