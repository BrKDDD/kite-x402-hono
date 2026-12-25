import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";

const options = {
  origin: "https://gateway.example",
  expectedNetwork: "testnet",
};

test("service diagnostics classify a 304 as an HTTP error", async () => {
  const report = await probeService(
    options,
    async () => new Response(null, { status: 304 }),
  );

  expect(report.ok).toBe(false);
  expect(report.checks).toEqual([
    { path: "/healthz", ok: false, code: "http_error", status: 304 },
    { path: "/readyz", ok: false, code: "http_error", status: 304 },
    { path: "/.well-known/x402", ok: false, code: "http_error", status: 304 },
  ]);
});

test("service diagnostics still classify a 302 as a redirect", async () => {
  const report = await probeService(options, async () =>
    Response.redirect("https://gateway.example/moved", 302),
  );

  expect(report.ok).toBe(false);
  expect(report.checks.map(({ code, status }) => ({ code, status }))).toEqual([
    { code: "redirect", status: 302 },
    { code: "redirect", status: 302 },
    { code: "redirect", status: 302 },
  ]);
});
