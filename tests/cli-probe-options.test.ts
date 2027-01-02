import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { harness } from "./helpers.js";

const repoCli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
let fixture: string;

beforeAll(() => {
  fixture = mkdtempSync(join(tmpdir(), "kite-cli-probe-opts-"));
  copyFileSync(repoCli, join(fixture, "cli.ts"));
  // Fail immediately if option validation lets execution reach module loading.
  writeFileSync(
    join(fixture, "service-probe.ts"),
    'throw new Error("service-probe module must remain unloaded"); export const probeService = () => {}; export const formatServiceProbe = () => "";',
  );
  writeFileSync(
    join(fixture, "app.ts"),
    'throw new Error("server module must remain unloaded"); export const createApp = () => {};',
  );
});

afterAll(() => {
  const target = resolve(fixture);
  if (!target.startsWith(resolve(tmpdir()) + sep))
    throw new Error("Unexpected fixture path");
  rmSync(target, { recursive: true, force: true });
});

async function runCli(
  args: string[],
  options: { cli?: string; cwd?: string } = {},
) {
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", options.cli ?? repoCli, ...args],
    {
      cwd: options.cwd ?? tmpdir(),
      env: {},
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const timer = setTimeout(() => child.kill(), 4000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout as ReadableStream).text(),
      new Response(child.stderr as ReadableStream).text(),
      child.exited,
    ]);
    return { stdout, stderr, code };
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

test("rejects repeated --probe-service and --network options before HTTP requests", async () => {
  const { app } = harness();
  let calls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      calls++;
      return app.fetch(request);
    },
  });
  try {
    const repeatedCases = [
      [
        "--probe-service",
        server.url.origin,
        "--network",
        "testnet",
        "--check-price-consistency",
        "--check-price-consistency",
        "--json",
      ],
      [
        "--probe-service",
        server.url.origin,
        "--network",
        "testnet",
        "--network",
        "mainnet",
        "--json",
      ],
      [
        "--probe-service",
        server.url.origin,
        "--probe-service",
        "https://SECRET.example",
        "--network",
        "testnet",
        "--json",
      ],
    ];
    for (const argv of repeatedCases) {
      const result = await runCli(argv);
      expect(result.code).toBe(1);
      expect(result.stderr).toBe("");
      const parsed = JSON.parse(result.stdout) as {
        ok: boolean;
        error: string;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.error).toMatch(/repeated/i);
      expect(result.stdout + result.stderr).not.toContain("SECRET");
    }
    expect(calls).toBe(0);

    const valid = await runCli([
      "--probe-service",
      server.url.origin,
      "--network",
      "testnet",
      "--json",
    ]);
    expect(valid.code).toBe(0);
    expect((JSON.parse(valid.stdout) as { ok: boolean }).ok).toBe(true);
    expect(calls).toBe(3);
  } finally {
    await server.stop(true);
  }
});

test("price comparison is opt-in and reports only the stale endpoint", async () => {
  const { app, events } = harness();
  let stale = true;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const response = await app.fetch(request);
      if (!stale || new URL(request.url).pathname !== "/readyz")
        return response;
      return Response.json({ ...(await response.json()), price: "$0.002" });
    },
  });
  try {
    const args = [
      "--probe-service",
      server.url.origin,
      "--network",
      "testnet",
      "--json",
    ];
    expect((await runCli(args)).code).toBe(0);
    const strict = [...args, "--check-price-consistency"];
    const mismatch = await runCli(strict);
    expect(mismatch.code).toBe(1);
    expect(mismatch.stderr).toBe("");
    expect(mismatch.stdout).not.toContain("$0.002");
    const report = JSON.parse(mismatch.stdout);
    expect(report.ok).toBe(false);
    expect(report.checks.filter((c: { ok: boolean }) => !c.ok)).toEqual([
      { path: "/readyz", status: 200, ok: false, code: "invalid_response" },
    ]);
    stale = false;
    expect((await runCli(strict)).code).toBe(0);
    expect(events).toEqual([]);
  } finally {
    await server.stop(true);
  }
});

test("price comparison cannot start the gateway or run another diagnostic", async () => {
  for (const mode of [
    [],
    ["--check-config"],
    ["--check-challenge", "https://example.com"],
  ]) {
    const result = await runCli(
      [...mode, "--check-price-consistency", "--json"],
      { cli: join(fixture, "cli.ts"), cwd: fixture },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      ok: false,
      error:
        "--check-price-consistency requires --probe-service or --probe-services-file.",
    });
  }
  expect((await runCli(["--help"])).stdout).toContain(
    "--check-price-consistency",
  );
});

test("rejects missing values before loading service-probe dependencies", async () => {
  const stubCli = join(fixture, "cli.ts");
  const missingJsonCases = [
    ["--probe-service", "--network", "testnet", "--json"],
    ["--probe-service", "https://example.com", "--network", "--json"],
  ];
  for (const argv of missingJsonCases) {
    const result = await runCli(argv, { cli: stubCli, cwd: fixture });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout) as { ok: boolean; error: string };
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/Supply a value/i);
    expect(result.stdout + result.stderr).not.toContain(
      "service-probe module must remain unloaded",
    );
    expect(result.stdout + result.stderr).not.toContain(
      "server module must remain unloaded",
    );
  }

  for (const argv of [
    ["--probe-service", "https://example.com", "--network"],
    ["--probe-service"],
  ]) {
    const result = await runCli(argv, { cli: stubCli, cwd: fixture });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/Supply a value/i);
    expect(result.stderr).not.toContain(
      "service-probe module must remain unloaded",
    );
    expect(result.stderr).not.toContain("server module must remain unloaded");
  }
});
