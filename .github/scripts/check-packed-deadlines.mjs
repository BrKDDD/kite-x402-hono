import assert from "node:assert/strict";

// Run in the clean consumer directory. No wallet or facilitator is involved.
const paths = new Set();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    paths.add(new URL(request.url).pathname);
    // Ignoring the requested deadline would yield a 503, not a timeout.
    await Bun.sleep(1000);
    return new Response(null, { status: 503 });
  },
});

async function diagnose(args) {
  const child = Bun.spawn(
    [
      "./node_modules/.bin/kite-x402-hono",
      ...args,
      "--network",
      "testnet",
      "--json",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const guard = setTimeout(() => child.kill(), 7000);
  try {
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    assert.equal(exit, 1, stderr);
    assert.equal(stderr, "");
    const report = JSON.parse(stdout);
    assert.equal(report.ok, false);
    return report;
  } finally {
    clearTimeout(guard);
  }
}

try {
  const origin = server.url.origin;
  const probe = await diagnose(["--probe-service", origin, "--timeout-ms=250"]);
  assert.ok(paths.has("/readyz"));
  assert.equal(
    probe.checks.find((row) => row.path === "/readyz")?.code,
    "timeout",
  );
  const challenge = await diagnose([
    "--check-challenge",
    origin + "/v1/echo",
    "--amount",
    "1000000000000000",
    "--pay-to",
    "0x1234567890123456789012345678901234567890",
    "--timeout-ms",
    "250",
  ]);
  assert.ok(paths.has("/v1/echo"));
  assert.equal(challenge.code, "timeout");
  console.log("Installed CLI honored both unpaid diagnostic deadlines.");
} finally {
  await server.stop(true);
}
