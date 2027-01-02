import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkDiagnosticOutput,
  writeDiagnosticOutput,
} from "../src/cli-output-file.js";
import { harness, PAY_TO } from "./helpers.js";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const validEnv = {
  PAY_TO,
  UPSTREAM_URL: "https://upstream.example",
  KITE_NETWORK: "testnet",
};
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kite-cli-output-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function run(args: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, "--no-env-file", cli, ...args], {
    cwd: dir,
    env,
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

test.each([
  ["valid", ["--check-config"], validEnv, 0],
  ["invalid", ["--check-config"], {}, 1],
  [
    "warning",
    ["--check-config", "--fail-on-warning"],
    { ...validEnv, KITE_NETWORK: "" },
    2,
  ],
] as [string, string[], Record<string, string>, number][])(
  "saves %s configuration reports in text and JSON and preserves exit codes",
  async (_name, args, env, expected) => {
    for (const format of [[], ["--json"]]) {
      const name = format.length ? "report.json" : "report with spaces.txt";
      const baseline = await run([...args, ...format], env);
      const saved = await run(["--output", name, ...args, ...format], env);
      expect(baseline.code).toBe(expected);
      expect(saved).toEqual({ stdout: "", stderr: "", code: expected });
      expect(readFileSync(join(dir, name), "utf8")).toBe(baseline.stdout);
      if (process.platform !== "win32")
        expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
    }
  },
);

test.each([true, false])(
  "saves local gateway and challenge reports (available: %s)",
  async (available) => {
    const { app, events } = harness();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: available
        ? app.fetch
        : () => new Response("simulated unavailable", { status: 503 }),
    });
    try {
      const commands = [
        ["--probe-service", server.url.origin, "--network", "testnet"],
        [
          "--check-challenge",
          server.url.href + "v1/echo",
          "--network",
          "testnet",
          "--amount",
          "1000000000000000",
          "--pay-to",
          PAY_TO,
        ],
      ];
      let index = 0;
      for (const command of commands) {
        for (const format of [[], ["--json"]]) {
          const file = join(dir, "report-" + index++);
          const baseline = await run([...command, ...format]);
          const saved = await run([...command, ...format, "--output", file]);
          expect(baseline.code).toBe(available ? 0 : 1);
          expect(saved).toEqual({
            stdout: "",
            stderr: "",
            code: baseline.code,
          });
          const content = readFileSync(file, "utf8");
          if (format.length) expect(JSON.parse(content).ok).toBe(available);
          else expect(content.trim().length).toBeGreaterThan(0);
        }
      }
      expect(events).toEqual([]);
    } finally {
      await server.stop(true);
    }
  },
);

test("text reports saved to files match standard output", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: 200 }),
  });
  try {
    const args = [
      "--check-challenge",
      server.url.href + "paid",
      "--network",
      "testnet",
      "--amount",
      "1",
      "--pay-to",
      PAY_TO,
    ];
    const baseline = await run(args);
    const saved = await run([...args, "--output", "challenge.txt"]);
    expect(saved.code).toBe(1);
    expect(readFileSync(join(dir, "challenge.txt"), "utf8")).toBe(
      baseline.stdout,
    );
  } finally {
    await server.stop(true);
  }
});

test("refuses existing files, directories and symbolic links before network requests", async () => {
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      requests++;
      return new Response(null, { status: 503 });
    },
  });
  try {
    const existing = join(dir, "existing.json");
    writeFileSync(existing, "keep this");
    mkdirSync(join(dir, "directory"));
    const paths = ["existing.json", "directory"];
    if (process.platform !== "win32") {
      symlinkSync(existing, join(dir, "link"));
      symlinkSync(join(dir, "absent"), join(dir, "dangling"));
      paths.push("link", "dangling");
    }
    for (const path of paths) {
      const result = await run([
        "--probe-service",
        server.url.origin,
        "--network",
        "testnet",
        "--output",
        path,
        "--json",
      ]);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toEqual({
        ok: false,
        error: "--output file already exists. Choose a new file path.",
      });
    }
    expect(requests).toBe(0);
    expect(readFileSync(existing, "utf8")).toBe("keep this");
    expect(existsSync(join(dir, "absent"))).toBe(false);
    if (process.platform !== "win32")
      expect(lstatSync(join(dir, "dangling")).isSymbolicLink()).toBe(true);
  } finally {
    await server.stop(true);
  }
});

test("does not overwrite a file created while diagnostics are running", async () => {
  const file = join(dir, "race.json");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      if (!existsSync(file)) writeFileSync(file, "created by another process");
      return new Response(null, { status: 503 });
    },
  });
  try {
    const result = await run([
      "--probe-service",
      server.url.origin,
      "--network",
      "testnet",
      "--output",
      file,
    ]);
    expect(result).toEqual({
      stdout: "",
      stderr: "--output file already exists. Choose a new file path.\n",
      code: 1,
    });
    expect(readFileSync(file, "utf8")).toBe("created by another process");
  } finally {
    await server.stop(true);
  }
});

test("only one concurrent writer can create the same report", async () => {
  const file = join(dir, "concurrent.json");
  const results = await Promise.allSettled([
    writeDiagnosticOutput(file, "first"),
    writeDiagnosticOutput(file, "second"),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  expect(readFileSync(file, "utf8")).toBe(
    results[0]!.status === "fulfilled" ? "first\n" : "second\n",
  );
});

test.each([
  [["--output", "report.txt"]],
  [["--help", "--output", "report.txt"]],
  [["--version", "--output", "report.txt"]],
  [["--check-config", "--help", "--output", "report.txt"]],
])(
  "requires a diagnostic mode and does not start the gateway: %j",
  async (args) => {
    const result = await run(args, validEnv);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--output requires");
    expect(readdirSync(dir)).toEqual([]);
  },
);

test.each([
  [[]],
  [[""]],
  [[" "]],
  [["-"]],
  [["--json"]],
  [["directory-like/"]],
  [["one", "--output", "two"]],
  [["missing/report.json"]],
])(
  "rejects invalid output arguments %j without creating files",
  async (values) => {
    const result = await run(["--check-config", "--output", ...values]);
    expect(result.code).toBe(1);
    if (values.includes("--json")) {
      expect(JSON.parse(result.stdout)).toEqual({
        ok: false,
        error: "Supply a file path for --output.",
      });
      expect(result.stderr).toBe("");
    } else {
      expect(result.stdout).toBe("");
      expect(result.stderr.length).toBeGreaterThan(0);
    }
    expect(readdirSync(dir)).toEqual([]);
  },
);

test("invalid diagnostic arguments do not create an output file", async () => {
  for (const args of [
    ["--probe-service", "invalid", "--network", "testnet"],
    ["--check-challenge", "invalid", "--network", "testnet"],
    ["--check-config", "--timeout-ms", "10"],
    ["--unknown", "--check-config"],
  ]) {
    const result = await run([...args, "--output", "report.json", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).ok).toBe(false);
  }
  expect(readdirSync(dir)).toEqual([]);
});

test("output errors do not disclose the supplied path", async () => {
  writeFileSync(join(dir, "SECRET-existing"), "keep");
  const existing = await run(["--check-config", "--output", "SECRET-existing"]);
  const missing = await run([
    "--check-config",
    "--output",
    "SECRET-missing/report",
  ]);
  for (const result of [existing, missing]) {
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain("SECRET");
  }
  await expect(checkDiagnosticOutput("bad\0path")).rejects.toThrow(
    "--output requires a new file path.",
  );
  await expect(
    writeDiagnosticOutput(join(dir, "SECRET-missing", "report"), "data"),
  ).rejects.toThrow("Could not write the --output file.");
});

test("help lists the output option", async () => {
  const result = await run(["--help"]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("--output PATH");
});
