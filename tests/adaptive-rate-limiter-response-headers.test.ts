import { expect, test } from "bun:test";
import { Hono } from "hono";
import {
  adaptiveRateLimiter,
  type AdaptiveRateLimiterOptions,
} from "../src/middleware/adaptiveRateLimiter.js";

test("preserves rate-limit headers on replaced responses and marks 429 no-store", async () => {
  const app = new Hono();
  app.use(
    adaptiveRateLimiter({
      maxRequests: 1,
      keyGenerator: () => "trusted-peer",
    }),
  );
  app.get("/", () => new Response("proxied", { status: 200 }));

  const allowed = await app.request("/");
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get("X-RateLimit-Limit")).toBe("1");
  expect(allowed.headers.get("X-RateLimit-Remaining")).toBe("0");

  const denied = await app.request("/");
  expect(denied.status).toBe(429);
  expect(denied.headers.get("Cache-Control")).toContain("no-store");
  expect(denied.headers.get("X-RateLimit-Limit")).toBe("1");
  expect(denied.headers.get("X-RateLimit-Remaining")).toBe("0");
});

test("snapshots keyGenerator at setup so later caller mutation cannot switch identity extraction", async () => {
  const options: AdaptiveRateLimiterOptions = {
    maxRequests: 1,
    keyGenerator: () => "fixed-identity",
  };
  const app = new Hono();
  app.use(adaptiveRateLimiter(options));
  app.get("/", (c) => c.text("ok"));

  // Attempt to bypass the limit by mutating options after registration.
  options.keyGenerator = (c) => c.req.header("x-attacker-id") ?? "other";

  expect(
    (await app.request("/", { headers: { "x-attacker-id": "a" } })).status,
  ).toBe(200);
  expect(
    (await app.request("/", { headers: { "x-attacker-id": "b" } })).status,
  ).toBe(429);
});
