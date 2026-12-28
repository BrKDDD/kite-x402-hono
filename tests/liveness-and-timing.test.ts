/**
 * Liveness and timing contract tests for the Kite x402 Hono wrapper.
 *
 * These tests pin down the operational surface of the app:
 * - `/healthz` and `/livez` must be safe to probe frequently, so they
 *   disable response storage (`Cache-Control: no-store`).
 * - Liveness probes must never call the payment facilitator, keeping
 *   probe traffic free of paid/network side effects.
 * - Every response carries an `x-response-time` header so clients can
 *   observe server latency, and CORS must expose it to browser dApps.
 */
import { expect, test } from "bun:test";
import { harness } from "./helpers.js";

/** Expected `x-response-time` format, e.g. `12.34ms` (two decimal places). */
const TIMING_PATTERN = /^\d+\.\d{2}ms$/;

/**
 * Health endpoints must opt out of caching for both GET and HEAD so
 * intermediaries never serve stale liveness state. HEAD responses must
 * also omit a body per HTTP semantics.
 */
test.each(["GET", "HEAD"])(
  "%s /healthz disables response storage",
  async (method) => {
    const { app } = harness();
    const response = await app.request("/healthz", { method });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    if (method === "HEAD") expect(response.body).toBeNull();
  },
);

/**
 * `/livez` reports process liveness with a minimal JSON payload and must
 * not touch the facilitator: `events` stays empty because no paid
 * verification/settlement traffic should be triggered by a probe.
 */
test("livez returns 200 with alive status and no-store caching", async () => {
  const { app, events } = harness();
  const response = await app.request("/livez");
  expect(response.status).toBe(200);
  const body = (await response.json()) as { ok: boolean; status: string };
  expect(body).toEqual({ ok: true, status: "alive" });
  expect(response.headers.get("cache-control")).toBe("no-store");
  // Liveness must never interact with facilitator
  expect(events).toEqual([]);
});

/**
 * The timing middleware should stamp `x-response-time` on every route,
 * including paid routes that short-circuit with a 402 challenge before
 * any handler logic runs.
 */
test("responses carry x-response-time header matching ms pattern", async () => {
  const { app } = harness();
  const resLivez = await app.request("/livez");
  const timeLivez = resLivez.headers.get("x-response-time");
  expect(timeLivez).not.toBeNull();
  expect(timeLivez!).toMatch(TIMING_PATTERN);

  const resHealth = await app.request("/healthz");
  const timeHealth = resHealth.headers.get("x-response-time");
  expect(timeHealth).not.toBeNull();
  expect(timeHealth!).toMatch(TIMING_PATTERN);

  const resChallenge = await app.request("/v1/protected");
  expect(resChallenge.status).toBe(402);
  const timeChallenge = resChallenge.headers.get("x-response-time");
  expect(timeChallenge).not.toBeNull();
  expect(timeChallenge!).toMatch(TIMING_PATTERN);
});

/**
 * Browser dApps need cross-origin access to the timing and request-id
 * headers; without `Access-Control-Expose-Headers` the browser would
 * hide them from client-side code.
 */
test("CORS exposes x-response-time to browser dApps", async () => {
  const { app } = harness({
    env: { CORS_ORIGIN: "https://agent.kite.ai" },
  });
  const response = await app.request("/v1/protected", {
    method: "GET",
    headers: {
      Origin: "https://agent.kite.ai",
    },
  });
  expect(response.status).toBe(402);
  const exposed = (
    response.headers.get("access-control-expose-headers") ?? ""
  ).toLowerCase();
  expect(exposed).toContain("x-response-time");
  expect(exposed).toContain("x-request-id");
});
