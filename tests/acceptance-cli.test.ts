import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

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
