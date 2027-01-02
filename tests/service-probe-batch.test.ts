import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatBatchProbe,
  probeServicesFile,
} from "../src/service-probe-batch.js";
import { harness } from "./helpers.js";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kite-probe-batch-"));
  file = join(dir, "gateways.txt");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function list(content: string | Uint8Array): string {
  writeFileSync(file, content);
  return file;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runCli(args: string[]) {
  const child = Bun.spawn([process.execPath, "--no-env-file", cli, ...args], {
    cwd: dir,
    env: {},
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => child.kill(), 5000);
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

test("probes a list with bounded concurrency and preserves file order", async () => {
  const { app, events } = harness();
  const origins = Array.from(
    { length: 6 },
    (_, i) => "https://gateway-" + i + ".example",
  );
  list(
    "\uFEFF# gateways\r\n\r\n" +
      origins.map((o) => "  " + o + "  ").join("\r\n") +
      "\r\n",
  );
  const active = new Map<string, number>();
  let maximum = 0;
  const calls: string[] = [];
  const report = await probeServicesFile(
    file,
    { expectedNetwork: "testnet" },
    async (url, init) => {
      const origin = new URL(url).origin;
      calls.push(new URL(url).pathname);
      expect(init.method).toBe("GET");
      expect(init.redirect).toBe("manual");
      expect(init.credentials).toBe("omit");
      active.set(origin, (active.get(origin) ?? 0) + 1);
      maximum = Math.max(maximum, active.size);
      try {
        await sleep(origin === origins[0] ? 30 : 2);
        return await app.fetch(new Request(url, init));
      } finally {
        const remaining = (active.get(origin) ?? 1) - 1;
        if (remaining === 0) active.delete(origin);
        else active.set(origin, remaining);
      }
    },
  );
  expect(maximum).toBe(3);
  expect(calls).toHaveLength(18);
  expect(new Set(calls)).toEqual(
    new Set(["/healthz", "/readyz", "/.well-known/x402"]),
  );
  expect(report).toMatchObject({
    ok: true,
    scope: "gateway-diagnostics-only",
    expectedNetwork: "eip155:2368",
    total: 6,
    passed: 6,
    failed: 0,
  });
  expect(report.results.map((r) => r.origin)).toEqual(origins);
  expect(report.results.map((r) => r.line)).toEqual([3, 4, 5, 6, 7, 8]);
  expect(events).toEqual([]);
});

test.each([1, 20])("accepts a list containing %i gateways", async (count) => {
  const { app } = harness();
  list(
    Array.from({ length: count }, (_, i) => "https://g" + i + ".example").join(
      "\n",
    ),
  );
  const report = await probeServicesFile(
    file,
    { expectedNetwork: "2368", concurrency: 1 },
    async (url, init) => app.fetch(new Request(url, init)),
  );
  expect(report.ok).toBe(true);
  expect(report.total).toBe(count);
});

test("continues after failed gateways and reports mixed results", async () => {
  const { app } = harness();
  list(
    [
      "https://first.example",
      "https://down.example",
      "https://mismatch.example",
      "https://last.example",
    ].join("\n"),
  );
  const report = await probeServicesFile(
    file,
    { expectedNetwork: "testnet" },
    async (url, init) => {
      if (url.startsWith("https://down.example"))
        throw new Error("private transport detail");
      if (url.startsWith("https://mismatch.example"))
        return Response.json({
          ok: true,
          network: "eip155:2366",
          asset: "USDC.e",
        });
      return app.fetch(new Request(url, init));
    },
  );
  expect(report).toMatchObject({ ok: false, total: 4, passed: 2, failed: 2 });
  expect(report.results.map((r) => r.ok)).toEqual([true, false, false, true]);
  expect(report.results[1]?.report?.checks[0]?.code).toBe("unreachable");
  expect(report.results[2]?.report?.checks[0]?.code).toBe("network_mismatch");
  const text = formatBatchProbe(report);
  expect(text).toContain("2 of 4 gateways passed");
  expect(text).toContain("Line 2: https://down.example");
  expect(JSON.stringify(report) + text).not.toContain(
    "private transport detail",
  );
});

test.each([
  ["", /at least one/],
  ["\n # comment\n", /at least one/],
  ["https://user:SECRET@gateway.example", /line 2/],
  ["https://gateway.example/path", /line 2/],
  ["https://gateway.example?SECRET", /line 2/],
  ["http://gateway.example", /line 2/],
  ["https://SECRET.example\\path", /line 2/],
  ["https://SECRET\t.example", /line 2/],
  ["https://FIRST.example:443/", /Duplicate.*line 2.*line 1/],
])(
  "rejects invalid list content before any request: %j",
  async (bad, error) => {
    list("https://first.example\n" + bad);
    if (!bad || bad.includes("# comment")) list(bad);
    let calls = 0;
    await expect(
      probeServicesFile(file, { expectedNetwork: "testnet" }, async () => {
        calls++;
        return new Response();
      }),
    ).rejects.toThrow(error);
    expect(calls).toBe(0);
  },
);

test("rejects oversized, unreadable and invalid UTF-8 inputs", async () => {
  let calls = 0;
  const probe = (path: string, expectedNetwork = "testnet") =>
    probeServicesFile(path, { expectedNetwork }, async () => {
      calls++;
      return new Response();
    });

  await expect(probe(join(dir, "missing.txt"))).rejects.toThrow(
    "readable regular UTF-8 file",
  );
  await expect(probe(dir)).rejects.toThrow("readable regular UTF-8 file");
  await expect(probe(list(new Uint8Array([0xff, 0xfe])))).rejects.toThrow(
    "readable regular UTF-8 file",
  );
  await expect(probe(list("#" + "a".repeat(16384)))).rejects.toThrow(
    "at most 16384 bytes",
  );
  await expect(
    probe(
      list(
        Array.from({ length: 21 }, (_, i) => "https://g" + i + ".example").join(
          "\n",
        ),
      ),
    ),
  ).rejects.toThrow("at most 20 gateways");
  list("https://gateway.example");
  await expect(probe(file, "unknown")).rejects.toThrow("expected Kite");
  await expect(
    probeServicesFile(file, { expectedNetwork: "testnet", timeoutMs: 0 }),
  ).rejects.toThrow("line 1");
  for (const concurrency of [0, 21, 1.5]) {
    await expect(
      probeServicesFile(file, { expectedNetwork: "testnet", concurrency }),
    ).rejects.toThrow("concurrency");
  }
  expect(calls).toBe(0);
});

test.skipIf(process.platform === "win32")(
  "rejects a FIFO without waiting for a writer",
  async () => {
    const fifo = join(dir, "fifo");
    const made = Bun.spawnSync(["mkfifo", fifo]);
    expect(made.exitCode).toBe(0);
    await expect(
      probeServicesFile(fifo, { expectedNetwork: "testnet" }),
    ).rejects.toThrow("readable regular UTF-8 file");
  },
);

test("forwards timeout and price consistency options to each probe", async () => {
  const { app } = harness();
  list("https://price.example\nhttps://slow.example");
  const report = await probeServicesFile(
    file,
    {
      expectedNetwork: "testnet",
      timeoutMs: 50,
      checkPriceConsistency: true,
    },
    async (url, init) => {
      if (url.startsWith("https://slow.example"))
        return new Promise<Response>(() => {});
      const response = await app.fetch(new Request(url, init));
      if (new URL(url).pathname === "/healthz") {
        const body = (await response.json()) as Record<string, unknown>;
        return Response.json({ ...body, price: "invalid" });
      }
      return response;
    },
  );
  expect(report.ok).toBe(false);
  expect(report.results[0]?.report?.checks[0]?.code).toBe("invalid_response");
  expect(report.results[1]?.report?.checks.map((c) => c.code)).toEqual([
    "timeout",
    "timeout",
    "timeout",
  ]);
});

test("CLI combines local gateway diagnostics and sets exit status", async () => {
  const { app, events } = harness();
  let mode = "mixed";
  const requests: string[] = [];
  const first = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      requests.push(req.method + " " + new URL(req.url).pathname);
      return app.fetch(req);
    },
  });
  const second = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      requests.push(req.method + " " + new URL(req.url).pathname);
      if (mode === "mixed") return new Response("unavailable", { status: 500 });
      return app.fetch(req);
    },
  });
  try {
    list(first.url.origin + "\n" + second.url.origin + "\n");
    const args = [
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
      "--timeout-ms",
      "2000",
    ];
    const mixed = await runCli([...args, "--json"]);
    expect(mixed.code).toBe(1);
    expect(mixed.stderr).toBe("");
    expect(JSON.parse(mixed.stdout)).toMatchObject({
      ok: false,
      total: 2,
      passed: 1,
      failed: 1,
    });

    const text = await runCli(args);
    expect(text.code).toBe(1);
    expect(text.stdout).toContain("1 of 2 gateways passed");

    const save = [...args, "--json", "--output", "batch.json"];
    expect(await runCli(save)).toEqual({ code: 1, stdout: "", stderr: "" });
    const saved = readFileSync(join(dir, "batch.json"), "utf8");
    expect(JSON.parse(saved)).toMatchObject({
      ok: false,
      passed: 1,
      failed: 1,
      results: [{ origin: first.url.origin }, { origin: second.url.origin }],
    });
    const calls = requests.length;
    const duplicate = await runCli(save);
    expect(duplicate.code).toBe(1);
    expect(JSON.parse(duplicate.stdout).error).toContain("already exists");
    expect(requests).toHaveLength(calls);
    expect(readFileSync(join(dir, "batch.json"), "utf8")).toBe(saved);

    mode = "healthy";
    const success = await runCli([
      ...args,
      "--check-price-consistency",
      "--json",
    ]);
    expect(success.code).toBe(0);
    expect(JSON.parse(success.stdout)).toMatchObject({
      ok: true,
      total: 2,
      passed: 2,
      failed: 0,
    });

    const before = requests.length;
    list(first.url.origin + "\nhttps://user:SECRET@gateway.example\n");
    const invalid = await runCli([...args, "--json"]);
    expect(invalid.code).toBe(1);
    expect(JSON.parse(invalid.stdout).ok).toBe(false);
    expect(invalid.stdout).toContain("line 2");
    expect(invalid.stdout + invalid.stderr).not.toContain("SECRET");
    expect(requests).toHaveLength(before);
    expect(
      requests.every((r) =>
        ["GET /healthz", "GET /readyz", "GET /.well-known/x402"].includes(r),
      ),
    ).toBe(true);
    expect(events).toEqual([]);
  } finally {
    first.stop(true);
    second.stop(true);
  }
});

test.each([
  [["--probe-services-file"], /Supply/],
  [["--probe-services-file", "gateways.txt"], /Supply/],
  [["--probe-services-file", "--network", "testnet"], /Supply/],
  [
    [
      "--probe-services-file",
      "gateways.txt",
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
    ],
    /repeated/,
  ],
  [
    [
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
      "--network",
      "mainnet",
    ],
    /repeated/,
  ],
  [
    [
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
      "--check-price-consistency",
      "--check-price-consistency",
    ],
    /repeated/,
  ],
  [
    [
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
      "--probe-service",
      "https://gateway.example",
    ],
    /one diagnostic mode/,
  ],
  [
    [
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
      "--check-config",
    ],
    /one diagnostic mode/,
  ],
  [
    [
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
      "--check-challenge",
      "https://gateway.example",
    ],
    /one diagnostic mode/,
  ],
  [
    [
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
      "--amount",
      "1000",
    ],
    /require --check-challenge/,
  ],
  [
    [
      "--probe-services-file",
      "gateways.txt",
      "--network",
      "testnet",
      "--timeout-ms",
      "0",
    ],
    /--timeout-ms/,
  ],
] as [string[], RegExp][])(
  "CLI rejects invalid batch arguments %#",
  async (args, error) => {
    list("https://gateway.example");
    const json = await runCli([...args, "--json"]);
    expect(json.code).toBe(1);
    expect(json.stderr).toBe("");
    const parsed = JSON.parse(json.stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(error);

    const text = await runCli(args);
    expect(text.code).toBe(1);
    expect(text.stdout).toBe("");
    expect(text.stderr).toMatch(error);
  },
);
