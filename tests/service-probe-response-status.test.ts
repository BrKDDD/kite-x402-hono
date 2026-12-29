import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";
import { harness } from "./helpers.js";

const options = {
  origin: "https://gateway.example",
  expectedNetwork: "testnet",
};

test("service probes classify and report the same status across body reads", async () => {
  const { app } = harness();
  let reads = 0;
  const report = await probeService(options, async (url) => {
    if (new URL(url).pathname !== "/readyz") return app.request(url);
    const response = Response.json(
      { ok: false, error: "maintenance_mode" },
      { status: 503 },
    );
    return Object.defineProperty(response, "status", {
      get() {
        return ++reads === 1 ? 503 : 200;
      },
    });
  });
  expect(reads).toBe(1);
  expect(report.checks.filter((check) => !check.ok)).toEqual([
    { path: "/readyz", ok: false, status: 503, code: "maintenance_mode" },
  ]);
});

test("an unreadable status is isolated to its endpoint and the body is released", async () => {
  const { app } = harness();
  let cancelled = false;
  const report = await probeService(options, async (url) => {
    if (new URL(url).pathname !== "/healthz") return app.request(url);
    const response = new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
    );
    return Object.defineProperty(response, "status", {
      get() {
        throw new Error("adapter detail");
      },
    });
  });
  expect(report.checks.filter((check) => !check.ok)).toEqual([
    { path: "/healthz", ok: false, code: "invalid_response" },
  ]);
  expect(cancelled).toBe(true);
});
