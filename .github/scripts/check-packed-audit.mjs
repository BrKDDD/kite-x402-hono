import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Run in the plain consumer after the smoke tests. Keep its lockfile intact.
const [archive, output] = process.argv.slice(2);
const { overrides } = JSON.parse(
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

const plain = audit(process.cwd());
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
  const blocksRelease = ({ vulnerabilities: v }) =>
    v.high > 0 || v.critical > 0;
  const evidence = {
    plain,
    configured,
    overrides,
    plainReleaseBlocked: blocksRelease(plain),
  };
  writeFileSync(output, JSON.stringify(evidence, null, 2) + "\n");
  if (evidence.plainReleaseBlocked)
    console.warn(
      "::warning::Default npm install has high or critical findings. Hold publication and review the consumer audit.",
    );
  if (blocksRelease(configured))
    throw new Error(
      "Configured consumer has high or critical production findings",
    );
  execFileSync(
    "bun",
    ["node_modules/kite-x402-hono/dist/acceptance-report.js", "--json"],
    {
      cwd: temp,
      timeout: 30000,
    },
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
