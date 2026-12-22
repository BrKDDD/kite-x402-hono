import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { harness, PAY_TO } from "./helpers.js";

let fixture: string;
beforeAll(() => {
  fixture = mkdtempSync(join(tmpdir(), "kite-cli-mode-"));
  for (const file of [
    "cli.ts",
    "cli-body-file.ts",
    "config.ts",
    "config-preflight.ts",
    "networks.ts",
    "firewall.ts",
    "service-probe.ts",
    "payment-challenge.ts",
  ]) {
    copyFileSync(
      fileURLToPath(new URL(`../src/${file}`, import.meta.url)),
      join(fixture, file),
    );
  }
  // 保留真实诊断模块；只有服务器入口会在误加载时立即失败。
  writeFileSync(
    join(fixture, "app.ts"),
    'throw new Error("server module must remain unloaded"); export const createApp = () => {};',
  );
  writeFileSync(join(fixture, "SECRET-invalid.json"), "SECRET invalid");
  writeFileSync(
    join(fixture, "SECRET-big.json"),
    '"' + "中".repeat(6000) + '"',
  );
  writeFileSync(join(fixture, "SECRET-utf8.json"), Buffer.from([34, 255, 34]));
});
afterAll(() => {
  const target = resolve(fixture);
  if (!target.startsWith(resolve(tmpdir()) + sep))
    throw new Error("Unexpected fixture path");
  rmSync(target, { recursive: true, force: true });
});

async function run(args: string[], cli = join(fixture, "cli.ts")) {
  const child = Bun.spawn([process.execPath, "--no-env-file", cli, ...args], {
    cwd: fixture,
    env: {
      PAY_TO: "0x1234567890123456789012345678901234567890",
      UPSTREAM_URL: "http://localhost:8081",
      KITE_NETWORK: "testnet",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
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

async function runHelp(
  env: Record<string, string>,
  flag: "-h" | "--help" = "--help",
): Promise<{
  stdout: string;
  stderr: string;
  code: number;
}> {
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", join(fixture, "cli.ts"), flag],
    {
      cwd: fixture,
      env,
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

const requiredKeys = ["PAY_TO", "UPSTREAM_URL"] as const;
const optionalKeys = [
  "KITE_NETWORK",
  "PRICE_USD",
  "SERVICE_DESCRIPTION",
  "PORT",
  "FACILITATOR_URL",
  "UPSTREAM_AUTH_HEADER",
  "UPSTREAM_AUTH_VALUE",
  "UPSTREAM_TIMEOUT_MS",
  "MAX_BODY_BYTES",
  "MAX_CONCURRENT_REQUESTS",
  "FACILITATOR_TIMEOUT_MS",
  "CORS_ORIGIN",
  "SHUTDOWN_TIMEOUT_MS",
  "MAINTENANCE_MODE",
  "RATE_LIMIT_RPS",
  "RATE_LIMIT_BURST",
  "FIREWALL_ALLOWLIST",
  "FIREWALL_BLOCKLIST",
  "TRUST_PROXY_HEADERS",
  "TRUSTED_PROXY_CIDRS",
  "LOG_FORMAT",
  "LOG_ENABLED",
] as const;

function helpKeys(stdout: string, group: string): string[] {
  const line = stdout
    .split(/\r?\n/)
    .find((candidate) => candidate.startsWith(`${group}:`));
  if (!line) throw new Error(`Missing ${group} help group`);
  return line
    .slice(group.length + 1)
    .split(",")
    .map((key) => key.trim());
}

test("help does not load the server module and lists config names by group", async () => {
  const result = await runHelp({});
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Usage: kite-x402-hono");
  expect(result.stderr).toBe("");
  const required = helpKeys(result.stdout, "Required");
  const optional = helpKeys(result.stdout, "Optional");
  expect(required).toEqual([...requiredKeys]);
  expect(optional).toEqual([...optionalKeys]);
  expect(required.filter((key) => optional.includes(key))).toEqual([]);
  expect([...required, ...optional]).toHaveLength(
    requiredKeys.length + optionalKeys.length,
  );
  expect(new Set([...required, ...optional]).size).toBe(
    requiredKeys.length + optionalKeys.length,
  );
}, 15000);

test("the short help flag follows the same offline path as long help", async () => {
  const long = await runHelp({});
  const short = await runHelp({}, "-h");
  expect(long.code).toBe(0);
  expect(short).toEqual(long);
});

test("help ignores merchant configuration and never echoes synthetic secrets", async () => {
  const empty = await runHelp({});
  const configured = await runHelp({
    PAY_TO: "0x1234567890123456789012345678901234567890",
    UPSTREAM_URL: "http://localhost:8081",
    KITE_NETWORK: "testnet",
    PRICE_USD: "0.001",
    SERVICE_DESCRIPTION: "SYNTHETIC_SERVICE_DESCRIPTION",
    PORT: "8080",
    FACILITATOR_URL: "http://localhost:8090/v2",
    UPSTREAM_AUTH_HEADER: "X-Synthetic-Auth",
    UPSTREAM_AUTH_VALUE: "SYNTHETIC_UPSTREAM_AUTH_VALUE",
    UPSTREAM_TIMEOUT_MS: "10000",
    MAX_BODY_BYTES: "1048576",
    MAX_CONCURRENT_REQUESTS: "64",
    FACILITATOR_TIMEOUT_MS: "90000",
    CORS_ORIGIN: "https://SYNTHETIC_CORS.example",
    SHUTDOWN_TIMEOUT_MS: "10000",
    MAINTENANCE_MODE: "true",
    RATE_LIMIT_RPS: "100",
    RATE_LIMIT_BURST: "200",
    FIREWALL_ALLOWLIST: "SYNTHETIC_FIREWALL_ALLOWLIST",
    FIREWALL_BLOCKLIST: "2001:db8::/32",
    TRUST_PROXY_HEADERS: "true",
    TRUSTED_PROXY_CIDRS: "127.0.0.1",
    LOG_FORMAT: "dev",
    LOG_ENABLED: "false",
  });
  expect(configured).toEqual(empty);
  expect(configured.code).toBe(0);
  expect(configured.stderr).toBe("");
  expect(configured.stdout).not.toContain("SYNTHETIC_");
}, 30000);

test("version reads the manifest next to the executable without loading the server", async () => {
  const packageDir = join(fixture, "package");
  const dist = join(packageDir, "dist");
  mkdirSync(dist, { recursive: true });
  const cli = join(dist, "cli.ts");
  copyFileSync(join(fixture, "cli.ts"), cli);
  writeFileSync(join(packageDir, "package.json"), '{"version":"1.2.3"}');
  const result = await run(["--version"], cli);
  expect(result).toEqual({ stdout: "1.2.3\n", stderr: "", code: 0 });
  const conflict = await run(["--version", "--check-config"], cli);
  expect(conflict).toEqual({
    stdout: "",
    stderr: "Use --version on its own.\n",
    code: 1,
  });
});
test("offline preflight does not load the server module", async () => {
  const result = await run(["--check-config", "--json"]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: true,
    scope: "configuration-only",
  });
  expect(result.stderr).toBe("");
});
test("JSON without a diagnostic mode returns a machine-readable usage error without loading the server", async () => {
  const result = await run(["--json"]);
  expect(result.code).toBe(1);
  expect(JSON.parse(result.stdout)).toEqual({
    ok: false,
    error:
      "--json requires --check-config, --probe-service or --check-challenge",
  });
  expect(result.stderr).toBe("");
});
test("incomplete service probe is rejected before loading dependencies", async () => {
  const result = await run([
    "--probe-service",
    "https://example.com",
    "--json",
  ]);
  expect(result.code).toBe(1);
  expect(JSON.parse(result.stdout).error).toContain("Supply --probe-service");
});
test("incomplete challenge policy is rejected before loading dependencies", async () => {
  const result = await run([
    "--check-challenge",
    "https://example.com/v1/test",
    "--json",
  ]);
  expect(result.code).toBe(1);
  expect(JSON.parse(result.stdout).error).toContain("Supply --check-challenge");
});

const challengeArgs = (url: string) => [
  "--check-challenge",
  url,
  "--network",
  "testnet",
  "--amount",
  "1000000000000000",
  "--pay-to",
  PAY_TO,
];

test("CLI sends exact JSON POST, preserves GET and bodyless POST, and redacts reports", async () => {
  const { app, events } = harness();
  const requests: { method: string; body: string; type: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      requests.push({
        method: req.method,
        body: await req.clone().text(),
        type: req.headers.get("content-type"),
      });
      expect(req.headers.has("authorization")).toBe(false);
      expect(req.headers.has("payment-signature")).toBe(false);
      return app.fetch(req);
    },
  });
  const body = '{"prompt":"私密 SECRET"}';
  writeFileSync(join(fixture, "private body.json"), body);
  try {
    for (const extra of [
      [],
      ["--method", "POST"],
      ["--method", "POST", "--body-file", "private body.json"],
    ]) {
      const result = await run([
        ...challengeArgs(`${server.url}v1/echo`),
        ...extra,
        "--json",
      ]);
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout).ok).toBe(true);
      expect(result.stdout + result.stderr).not.toContain("SECRET");
      expect(result.stdout + result.stderr).not.toContain("private body");
    }
    expect(requests).toEqual([
      { method: "GET", body: "", type: null },
      { method: "POST", body: "", type: null },
      { method: "POST", body, type: "application/json" },
    ]);
    expect(events).toEqual([]);
  } finally {
    await server.stop(true);
  }
});

const invalidChallengeVariants = [
  ["--method"],
  ["--method", "--json"],
  ["--method", "put"],
  ["--method", "POST", "--method", "GET"],
  ["--body-file", "SECRET-missing.json"],
  ["--method", "POST", "--body-file"],
  [
    "--method",
    "POST",
    "--body-file",
    "SECRET-invalid.json",
    "--body-file",
    "SECRET-invalid.json",
  ],
  ...[
    "SECRET-invalid.json",
    "SECRET-big.json",
    "SECRET-utf8.json",
    "SECRET-missing.json",
    ".",
  ].map((path) => ["--method", "POST", "--body-file", path]),
];

// 每组参数独立使用默认测试预算；不改变run()现有4秒子进程上界或任何错误/隐私断言。
for (const [index, extra] of invalidChallengeVariants.entries()) {
  test(`CLI rejects invalid challenge argument case ${index + 1} without HTTP or sensitive errors`, async () => {
    let calls = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        calls++;
        return new Response();
      },
    });
    try {
      const result = await run([
        ...challengeArgs(server.url.href),
        ...extra,
        "--json",
      ]);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).ok).toBe(false);
      expect(result.stdout + result.stderr).not.toContain("SECRET");
      expect(result.stderr).toBe("");
      expect(calls).toBe(0);
    } finally {
      await server.stop(true);
    }
  });
}

test("POST options cannot silently enter other modes or start the server", async () => {
  for (const mode of [
    [],
    ["--check-config"],
    ["--probe-service", "https://example.com"],
  ]) {
    const result = await run([...mode, "--method", "POST", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain(
      "require --check-challenge",
    );
    expect(result.stderr).toBe("");
  }
});

test("body-file reader accepts exact byte limit and rejects FIFOs without blocking", async () => {
  const { readChallengeBodyFile } = await import("../src/cli-body-file.js");
  const path = join(fixture, "boundary.json");
  const body = '"' + "中".repeat(5460) + 'xx"';
  writeFileSync(path, body);
  expect(Buffer.byteLength(body)).toBe(16384);
  expect(await readChallengeBodyFile(path)).toBe(body);
  writeFileSync(path, body + " ");
  await expect(readChallengeBodyFile(path)).rejects.toThrow("at most 16384");
  if (process.platform !== "win32") {
    const fifo = join(fixture, "body.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    await expect(readChallengeBodyFile(fifo)).rejects.toThrow(
      "regular UTF-8 file",
    );
  }
});

test.each(["--check-confgi", "--unknown", "unexpected-positional"])(
  "unsupported argument %s cannot fall through to server startup",
  async (argument) => {
    const result = await run([argument]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Unsupported CLI argument");
    expect(result.stderr).not.toContain("server module must remain unloaded");
  },
);

test("offline JSON diagnostics cannot silently ignore an unsupported option", async () => {
  const result = await run(["--check-config", "--unexpected", "--json"]);
  expect(result.code).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: false,
    error: "Unsupported CLI argument. Use --help for supported options.",
  });
  expect(result.stderr).toBe("");
});

test.each(["--probe-service", "--check-challenge"])(
  "%s refuses unsupported arguments before making diagnostic HTTP requests",
  async (mode) => {
    let calls = 0;
    // 仅监听回环地址并记录未付款诊断请求，不启动付费服务或接触外部网络。
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        calls++;
        return Response.json({});
      },
    });
    try {
      const result = await run([
        mode,
        server.url.origin,
        "--network",
        "testnet",
        ...(mode === "--check-challenge"
          ? [
              "--amount",
              "1000",
              "--pay-to",
              "0x1234567890123456789012345678901234567890",
            ]
          : []),
        "--unexpected",
        "--json",
      ]);
      expect(result.code).toBe(1);
      expect(calls).toBe(0);
      expect(JSON.parse(result.stdout).error).toContain(
        "Unsupported CLI argument",
      );
    } finally {
      server.stop(true);
    }
  },
);

test.each([
  ["--network", "testnet"],
  ["--amount", "1000"],
  ["--pay-to", PAY_TO],
])(
  "rejects misplaced %s before startup or offline preflight",
  async (flag, value) => {
    const startup = await run([flag, value]);
    expect(startup.code).toBe(1);
    expect(startup.stderr).toContain(flag);
    expect(startup.stdout).toBe("");

    const offline = await run(["--check-config", flag, value, "--json"]);
    expect(offline.code).toBe(1);
    expect(JSON.parse(offline.stdout)).toMatchObject({ ok: false });
    expect(offline.stderr).toBe("");
  },
);

test("rejects challenge policy options before a service probe makes requests", async () => {
  let calls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      calls++;
      return Response.json({});
    },
  });
  try {
    for (const [flag, value] of [
      ["--amount", "1000"],
      ["--pay-to", PAY_TO],
    ] as const) {
      const result = await run(
        [
          "--probe-service",
          server.url.origin,
          "--network",
          "testnet",
          flag,
          value,
          "--json",
        ],
        fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
      );
      expect(calls).toBe(0);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).error).toContain("--check-challenge");
      expect(result.stdout).not.toContain(value);
    }
  } finally {
    await server.stop(true);
  }
});
