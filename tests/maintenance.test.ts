/**
 * Maintenance mode behavior tests.
 *
 * When `MAINTENANCE_MODE=true`, the service must:
 * - keep `/healthz` returning 200 so liveness probes do not restart the process,
 * - drain `/readyz` and all `/v1/*` routes with 503, `Retry-After: 60`, and `Cache-Control: no-store`,
 * - avoid touching payment verification or the upstream proxy while draining.
 */
import { expect, test } from "bun:test";
import { harness } from "./helpers.js";

// Shared drain contract: every drained route must return 503 with the same
// backoff headers so clients behave consistently across probes and paid routes.
function assertDrainResponse(res: Response): void {
  expect(res.status).toBe(503);
  expect(res.headers.get("retry-after")).toBe("60");
  expect(res.headers.get("cache-control")).toBe("no-store");
}

// Liveness must stay green during maintenance; otherwise orchestrators would
// restart the process and defeat the drain.
test("maintenance mode keeps healthz 200 alive", async () => {
  const { app } = harness({
    env: { MAINTENANCE_MODE: "true" },
  });
  const res = await app.request("/healthz");
  expect(res.status).toBe(200);
  const body = (await res.json()) as { ok: boolean };
  expect(body.ok).toBe(true);
});

// Readiness probes should share the same retry contract as paid routes so
// clients back off consistently instead of hammering the service.
test("maintenance mode gives readiness probes the same 60 second retry delay as paid routes", async () => {
  const { app } = harness({
    env: { MAINTENANCE_MODE: "true" },
  });
  const res = await app.request("/readyz");
  assertDrainResponse(res);
  const body = (await res.json()) as { ok: boolean; error: string };
  expect(body).toEqual({ ok: false, error: "maintenance_mode" });
});

// Paid routes must be drained with a machine-readable error and no side
// effects: no payment verification and no upstream proxy call.
test("maintenance mode drains /v1/* endpoints with 503 and Retry-After", async () => {
  const { app, events } = harness({
    env: { MAINTENANCE_MODE: "true" },
  });
  const res = await app.request("/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "hello" }),
  });
  assertDrainResponse(res);
  const body = (await res.json()) as { error: string; message: string };
  expect(body.error).toBe("maintenance_mode");
  expect(body.message).toBe("Service is currently undergoing maintenance");
  // Ensure no payment verification or upstream proxy was touched
  expect(events).toEqual([]);
});

// Sanity check that maintenance mode is opt-in: without the env var, readiness
// succeeds and paid routes fall back to the normal 402 payment challenge.
test("service operates normally when MAINTENANCE_MODE is not set", async () => {
  const { app } = harness();
  const readyRes = await app.request("/readyz");
  expect(readyRes.status).toBe(200);
  expect(readyRes.headers.get("retry-after")).toBeNull();

  const v1Res = await app.request("/v1/echo");
  // Default without payment signature returns 402 challenge
  expect(v1Res.status).toBe(402);
});
