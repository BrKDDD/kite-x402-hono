import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Run in the plain consumer after the smoke tests. Keep its lockfile intact.
const [archive, output] = process.argv.slice(2);
const { overrides = {} } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

function audit(cwd) {
  const result = spawnSync("npm", ["audit", "--omit=dev", "--json"], {
    cwd,
    encoding: "utf8",
    timeout: 90000,
  });
  if (result.error) throw result.error;
  const report = JSON.parse(result.stdout);
  if (
    ![0, 1].includes(result.status) ||
    report.error ||
    !report.metadata?.vulnerabilities
  )
    throw new Error("npm did not return a production audit report");
  const { packages } = JSON.parse(
    readFileSync(join(cwd, "package-lock.json"), "utf8"),
  );
  const versions = (name) =>
    [
      ...new Set(
        Object.entries(packages)
          .filter(([path]) => path.endsWith(`node_modules/${name}`))
          .map(([, entry]) => entry.version),
      ),
    ].sort();
  return {
    versions: {
      hono: versions("hono"),
      viem: versions("viem"),
      ws: versions("ws"),
    },
    vulnerabilities: report.metadata.vulnerabilities,
    affectedPackages: Object.keys(report.vulnerabilities).sort(),
  };
}

function auditConfiguredConsumer() {
  // npm ignores a library's overrides. Only install a second copy when
  // the repository actually has a distinct root policy to exercise.
  if (Object.keys(overrides).length === 0) return null;
  const temp = mkdtempSync(join(tmpdir(), "kite-consumer-audit-"));
  try {
    writeFileSync(
      join(temp, "package.json"),
      JSON.stringify({ private: true, overrides }),
    );
    execFileSync(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        resolve(archive),
      ],
      {
        cwd: temp,
        stdio: "inherit",
      },
    );
    const configured = audit(temp);
    if (blocksRelease(configured)) return configured;
    execFileSync(
      "bun",
      ["node_modules/kite-x402-hono/dist/acceptance-report.js", "--json"],
      {
        cwd: temp,
        timeout: 30000,
      },
    );
    return configured;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function blocksRelease({ vulnerabilities: v }) {
  return v.high > 0 || v.critical > 0;
}

const plain = audit(process.cwd());
const configured = auditConfiguredConsumer();
const plainReleaseBlocked = blocksRelease(plain);
writeFileSync(
  output,
  JSON.stringify(
    { plain, configured, overrides, plainReleaseBlocked },
    null,
    2,
  ) + "\n",
);
if (plainReleaseBlocked)
  throw new Error(
    "Default npm install has high or critical production findings",
  );
if (configured && blocksRelease(configured))
  throw new Error(
    "Configured consumer has high or critical production findings",
  );
