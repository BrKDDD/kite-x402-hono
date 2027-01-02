import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = new URL(
  "../.github/scripts/check-packed-audit.mjs",
  import.meta.url,
);
const fixture = new URL("./fixtures/packed-audit-npm.mjs", import.meta.url);
const node = Bun.which("node");

function runAudit(status: number, response: unknown) {
  if (!node) throw new Error("Node is required for the packed consumer audit");
  const dir = mkdtempSync(join(tmpdir(), "kite-audit-"));
  try {
    // Keep this consumer override-free even if the repository adds overrides.
    const scripts = join(dir, ".github", "scripts");
    mkdirSync(scripts, { recursive: true });
    const entry = join(scripts, "check-packed-audit.mjs");
    copyFileSync(script, entry);
    writeFileSync(join(dir, "package.json"), "{}");
    writeFileSync(
      join(dir, "package-lock.json"),
      JSON.stringify({
        packages: { "node_modules/ws": { version: "8.23.1" } },
      }),
    );
    const output = join(dir, "audit.json");
    const result = Bun.spawnSync(
      [node, "--import", fixture.href, entry, "unused.tgz", output],
      {
        cwd: dir,
        env: {
          PATH: dir,
          AUDIT_FIXTURE: JSON.stringify({
            status,
            stdout: JSON.stringify(response),
          }),
        },
        timeout: 5000,
      },
    );
    return {
      code: result.exitCode,
      error: result.stderr.toString(),
      report: existsSync(output)
        ? JSON.parse(readFileSync(output, "utf8"))
        : null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [severity, blocked] of [
  ["none", false],
  ["low", false],
  ["moderate", false],
  ["high", true],
  ["critical", true],
] as const) {
  test(`packed consumer audit records ${severity} findings before exit`, () => {
    const counts = {
      info: 0,
      low: 0,
      moderate: 0,
      high: 0,
      critical: 0,
      total: 0,
    };
    if (severity !== "none") {
      counts[severity] = 1;
      counts.total = 1;
    }
    // npm may exit 1 even for findings below the release threshold.
    const result = runAudit(counts.total, {
      metadata: { vulnerabilities: counts },
      vulnerabilities: counts.total ? { ws: { severity } } : {},
    });
    expect(result.code).toBe(blocked ? 1 : 0);
    expect(result.report).toEqual({
      plain: {
        versions: { hono: [], viem: [], ws: ["8.23.1"] },
        vulnerabilities: counts,
        affectedPackages: counts.total ? ["ws"] : [],
      },
      configured: null,
      overrides: {},
      plainReleaseBlocked: blocked,
    });
    if (blocked)
      expect(result.error).toContain(
        "Default npm install has high or critical",
      );
    else expect(result.error).toBe("");
  });
}

const clean = {
  metadata: {
    vulnerabilities: {
      info: 0,
      low: 0,
      moderate: 0,
      high: 0,
      critical: 0,
      total: 0,
    },
  },
  vulnerabilities: {},
};

for (const [reason, status, response] of [
  ["registry error", 1, { ...clean, error: { code: "E503" } }],
  ["unexpected exit status", 2, clean],
  ["missing audit metadata", 0, { vulnerabilities: {} }],
] as const) {
  test(`packed consumer audit rejects ${reason} without issuing a clean report`, () => {
    const result = runAudit(status, response);
    expect(result.code).toBe(1);
    expect(result.error).toContain(
      "npm did not return a production audit report",
    );
    expect(result.report).toBeNull();
  });
}
