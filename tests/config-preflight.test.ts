import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  checkConfig,
  formatConfigPreflight,
  loadConfig,
} from "../src/index.js";
const valid = {
  PAY_TO: "0x1234567890123456789012345678901234567890",
  UPSTREAM_URL: "http://localhost:8081",
  KITE_NETWORK: "testnet",
};

test("a nonnumeric port produces a PORT diagnostic", () => {
  const report = checkConfig({ ...valid, PORT: "abc" });
  expect(report.ok).toBe(false);
  expect(report.scope).toBe("configuration-only");
  expect(report.errors.map((error) => error.field)).toEqual(["PORT"]);
  expect(formatConfigPreflight(report)).toContain("ERROR PORT:");
});

test("preflight aggregates errors without echoing input or credentials", () => {
  const input = {
    ...valid,
    PAY_TO: "secret-wallet",
    UPSTREAM_URL: "https://user:secret-pass@example.com",
    PORT: "70000",
    FIREWALL_ALLOWLIST: "secret-rule",
    UPSTREAM_AUTH_VALUE: "secret-token\r\nx",
  };
  const before = { ...input };
  const report = checkConfig(input);
  expect(report.ok).toBe(false);
  expect(report.errors.map((e) => e.field)).toEqual(
    expect.arrayContaining([
      "PAY_TO",
      "UPSTREAM_URL",
      "PORT",
      "FIREWALL_ALLOWLIST",
      "UPSTREAM_AUTH_VALUE",
    ]),
  );
  expect(JSON.stringify(report)).not.toContain("secret-");
  expect(formatConfigPreflight(report)).not.toContain("secret-");
  expect(input).toEqual(before);
  expect(report.summary).toBeUndefined();
});
test("missing required fields are reported together", () => {
  expect(checkConfig({}).errors.map((e) => e.field)).toEqual([
    "PAY_TO",
    "UPSTREAM_URL",
  ]);
});
test("preflight matches startup validation for representative field boundaries", () => {
  const cases = [
    { KITE_NETWORK: "base" },
    { PRICE_USD: "0" },
    { PRICE_USD: "0.0000001" },
    { PRICE_USD: "$0.001" },
    { KITE_NETWORK: "eip155:2366" },
    { PORT: "65535" },
    { MAX_BODY_BYTES: "16777217" },
    { FACILITATOR_URL: "http://remote.example/v2" },
    { CORS_ORIGIN: "*" },
    { CORS_ORIGIN: "https://example.com/path" },
    { UPSTREAM_AUTH_HEADER: "payment-signature" },
    { RATE_LIMIT_RPS: "0" },
    { TRUSTED_PROXY_CIDRS: "::1/129" },
    { FIREWALL_BLOCKLIST: "192.0.2.0/24" },
  ];
  for (const extra of cases) {
    const env = { ...valid, ...extra };
    let accepted = true;
    try {
      loadConfig(env);
    } catch {
      accepted = false;
    }
    expect(checkConfig(env).ok).toBe(accepted);
  }
});
test("summary preserves exact Kite amounts and excludes endpoint and auth secrets", () => {
  const report = checkConfig({
    ...valid,
    UPSTREAM_AUTH_VALUE: "private-token",
    UPSTREAM_URL: "https://private-host.example",
    PRICE_USD: "0.001",
  });
  expect(report.summary).toEqual({
    network: "eip155:2368",
    asset: "pieUSD",
    priceAtomic: "1000000000000000",
  });
  expect(JSON.stringify(report)).not.toContain("private-");
  expect(report.warnings).toEqual([]);
});
test("preflight explains a custom upstream header with no server value", () => {
  for (const value of [undefined, "", "  "]) {
    const report = checkConfig({
      ...valid,
      UPSTREAM_AUTH_HEADER: "  X-Private-Fixture  ",
      UPSTREAM_AUTH_VALUE: value,
    });
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings.map((w) => w.field)).toEqual([
      "UPSTREAM_AUTH_VALUE",
    ]);
    const text = formatConfigPreflight(report);
    expect(text).toContain("UPSTREAM_AUTH_HEADER");
    expect(text).toContain("removes");
    expect(JSON.stringify(report).toLowerCase()).not.toContain(
      "private-fixture",
    );
    expect(text.toLowerCase()).not.toContain("private-fixture");
  }
});

test("preflight keeps default headers and configured credentials quiet", () => {
  for (const extra of [
    {},
    { UPSTREAM_AUTH_HEADER: "  " },
    { UPSTREAM_AUTH_HEADER: "  AuThOrIzAtIoN " },
    {
      UPSTREAM_AUTH_HEADER: "X-Private-Fixture",
      UPSTREAM_AUTH_VALUE: "private-token",
    },
  ]) {
    const report = checkConfig({ ...valid, ...extra });
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
    expect(JSON.stringify(report).toLowerCase()).not.toContain("private-");
    expect(formatConfigPreflight(report).toLowerCase()).not.toContain(
      "private-",
    );
  }
});

test("operational warnings do not turn valid configuration into an error", () => {
  const report = checkConfig({
    ...valid,
    KITE_NETWORK: "",
    TRUST_PROXY_HEADERS: "true",
    RATE_LIMIT_BURST: "20",
    MAINTENANCE_MODE: "true",
  });
  expect(report.ok).toBe(true);
  expect(report.warnings.map((w) => w.field)).toEqual([
    "KITE_NETWORK",
    "TRUST_PROXY_HEADERS",
    "RATE_LIMIT_BURST",
    "MAINTENANCE_MODE",
  ]);
});

test("preflight warns about logging fallbacks without echoing the configured values", () => {
  const env = { ...valid, LOG_FORMAT: "unexpected-format", LOG_ENABLED: "off" };
  expect(loadConfig(env)).toMatchObject({
    logFormat: "json",
    logEnabled: true,
  });
  const report = checkConfig(env);
  expect(report.ok).toBe(true);
  expect(report.errors).toEqual([]);
  expect(report.warnings.map((warning) => warning.field)).toEqual([
    "LOG_FORMAT",
    "LOG_ENABLED",
  ]);
  const output = formatConfigPreflight(report);
  expect(output).toContain("startup uses json");
  expect(output).toContain("startup leaves access logging enabled");
  expect(JSON.stringify(report)).not.toContain("unexpected-format");
  expect(output).not.toContain("unexpected-format");
});

test.each([
  [undefined, undefined],
  ["  ", ""],
  [" json ", " true "],
  [" dev ", " false "],
])(
  "preflight does not warn for supported or unset log settings",
  (format, enabled) => {
    const report = checkConfig({
      ...valid,
      LOG_FORMAT: format,
      LOG_ENABLED: enabled,
    });
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
  },
);

test("CLI exits without opening a port or contacting the facilitator", async () => {
  // 子进程需要系统路径；URL pathname 会保留空格编码和 Windows 盘符前缀。
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  // Keeping the requested port occupied proves preflight never starts Bun.serve.
  const server = Bun.serve({ port: 0, fetch: () => new Response("occupied") });
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    child = Bun.spawn(
      [process.execPath, "--no-env-file", cli, "--check-config", "--json"],
      {
        cwd: tmpdir(),
        env: {
          ...valid,
          PORT: String(server.port),
          FACILITATOR_URL: "http://127.0.0.1:1/v2",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const timer = setTimeout(() => child?.kill(), 5000);
    try {
      const output = await new Response(child.stdout as ReadableStream).text();
      expect(await child.exited).toBe(0);
      expect(JSON.parse(output).scope).toBe("configuration-only");
      expect(JSON.parse(output).ok).toBe(true);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    child?.kill();
    server.stop(true);
  }
});
test("CLI invalid configuration returns JSON and exit code 1", async () => {
  // 子进程需要系统路径；URL pathname 会保留空格编码和 Windows 盘符前缀。
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", cli, "--check-config", "--json"],
    {
      cwd: tmpdir(),
      env: { PAY_TO: "invalid", UPSTREAM_URL: "invalid" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const timer = setTimeout(() => child.kill(), 5000);
  try {
    const output = await new Response(child.stdout as ReadableStream).text();
    expect(await child.exited).toBe(1);
    expect(JSON.parse(output).errors).toHaveLength(2);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
});

test("preflight explains an unrecognized maintenance setting without echoing it", () => {
  const env = { ...valid, MAINTENANCE_MODE: "enable-drain" };
  expect(loadConfig(env).maintenanceMode).toBe(false);
  const report = checkConfig(env);
  expect(report.ok).toBe(true);
  expect(report.warnings.map(({ field }) => field)).toEqual([
    "MAINTENANCE_MODE",
  ]);
  expect(formatConfigPreflight(report)).toContain("maintenance mode disabled");
  expect(JSON.stringify(report)).not.toContain(env.MAINTENANCE_MODE);
});

test("maintenance diagnostics follow startup for explicit, blank and unset values", () => {
  for (const value of [
    undefined,
    "",
    "  ",
    " false ",
    "FALSE",
    "0",
    " TrUe ",
    "1",
  ]) {
    const env = { ...valid, MAINTENANCE_MODE: value };
    const enabled = loadConfig(env).maintenanceMode;
    const report = checkConfig(env);
    expect(report.ok).toBe(true);
    expect(report.warnings.map(({ message }) => message)).toEqual(
      enabled
        ? ["Maintenance mode is enabled: paid routes and readiness return 503."]
        : [],
    );
  }
});

test("preflight can require a warning-free configuration for CI", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  for (const [env, flags, expectedExit, expectedWarnings] of [
    [{ ...valid, LOG_FORMAT: "plain" }, [], 0, 1],
    [{ ...valid, LOG_FORMAT: "plain" }, ["--fail-on-warning"], 2, 1],
    [{ ...valid, UPSTREAM_AUTH_HEADER: "X-Api-Key" }, [], 0, 1],
    [
      { ...valid, UPSTREAM_AUTH_HEADER: "X-Api-Key" },
      ["--fail-on-warning"],
      2,
      1,
    ],
    [valid, ["--fail-on-warning"], 0, 0],
    [{ ...valid, PORT: "0" }, ["--fail-on-warning"], 1, 0],
  ] as const) {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        cli,
        "--check-config",
        "--json",
        ...flags,
      ],
      { cwd: tmpdir(), env, stdout: "pipe", stderr: "pipe", timeout: 4000 },
    );
    expect(result.exitCode).toBe(expectedExit);
    const report = JSON.parse(result.stdout.toString());
    expect(report.ok).toBe(expectedExit !== 1);
    expect(report.warnings).toHaveLength(expectedWarnings);
  }
  const misplaced = Bun.spawnSync(
    [process.execPath, "--no-env-file", cli, "--fail-on-warning", "--json"],
    { cwd: tmpdir(), env: {}, stdout: "pipe", stderr: "pipe", timeout: 4000 },
  );
  expect(misplaced.exitCode).toBe(1);
  expect(JSON.parse(misplaced.stdout.toString())).toEqual({
    ok: false,
    error: "--fail-on-warning requires --check-config.",
  });
});
