import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runLocalAcceptance } from "../src/local-acceptance.js";
import { runDeliveryAcceptance } from "../src/delivery-acceptance.js";

function runCli(name: string, ...args: string[]) {
  const entrypoint = fileURLToPath(
    new URL(`../src/${name}.ts`, import.meta.url),
  );
  return Bun.spawnSync([process.execPath, entrypoint, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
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
      `Usage: bun dist/${entrypoint}.js [--json | --help]\n`,
    );
    expect(help.stdout.toString()).toContain(description);
    expect(help.stdout.toString()).toContain("--json  Print");
    expect(help.stderr.toString()).toBe("");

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

    await Bun.write(deliveryPath, "incomplete JSON");
    const malformed = runCli("acceptance-report", ...args);
    expect(malformed.exitCode).toBe(1);
    expect(malformed.stderr.toString()).toContain("Could not read");
    expect(malformed.stdout.toString()).toBe("");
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
