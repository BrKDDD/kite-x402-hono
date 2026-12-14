import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";
import { harness } from "./helpers.js";

const options = {
  origin: "https://gateway.example",
  expectedNetwork: "testnet",
};

const healthy = {
  ok: true,
  network: "eip155:2368",
  asset: "pieUSD",
};

async function probeReadiness(body: unknown, status = 200) {
  const { app } = harness();
  return probeService(options, async (url) => {
    const path = new URL(url).pathname;
    if (path === "/readyz") return Response.json(body, { status });
    return app.request(path);
  });
}

test.each([
  "maintenance_mode",
  "facilitator_unavailable",
  "network_not_offered",
])("readiness cannot pass while declaring %s", async (error) => {
  const report = await probeReadiness({ ...healthy, error });
  expect(report.checks.map((check) => check.code)).toEqual([
    "ok",
    "invalid_response",
    "ok",
  ]);
  expect(report.checks[1]).toEqual({
    path: "/readyz",
    ok: false,
    code: "invalid_response",
    status: 200,
  });
  expect(report.ok).toBe(false);

  const unavailable = await probeReadiness({ ok: false, error }, 503);
  expect(unavailable.checks[1]).toEqual({
    path: "/readyz",
    ok: false,
    code: error,
    status: 503,
  });
});

test("healthy readiness remains compatible with optional metadata", async () => {
  for (const body of [healthy, { ...healthy, error: null }]) {
    const report = await probeReadiness(body);
    expect(report.ok).toBe(true);
    expect(report.checks.map((check) => check.code)).toEqual([
      "ok",
      "ok",
      "ok",
    ]);
  }
});
