import { expect, test } from "bun:test";
import { Hono } from "hono";
import { IdempotencyCache } from "../src/idempotency.js";
import { corsAllowlistValidator } from "../src/middleware/corsAllowlistValidator.js";
import { harness, signature } from "./helpers.js";

const origin = "https://agent.example";

function fixture(credentials = false) {
  const gateway = harness({ idempotencyCache: new IdempotencyCache() });
  const app = new Hono();
  // 使用独立白名单替代网关内置 CORS，实际付款和缓存路径仍由网关执行。
  app.use(
    "*",
    corsAllowlistValidator({ allowedDomains: [origin], credentials }),
  );
  app.all("*", (c) => gateway.app.fetch(c.req.raw));
  return { app, gateway };
}

for (const credentials of [false, true]) {
  test(`allowlisted CORS exposes actual paid replay metadata (credentials=${credentials})`, async () => {
    const { app, gateway } = fixture(credentials);
    const headers = {
      origin,
      "payment-signature": await signature(gateway.app),
      "idempotency-key": "cors-replay",
    };
    const first = await app.request("/v1/echo", { headers });
    const replay = await app.request("/v1/echo", { headers });
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(await replay.text()).toBe(await first.text());
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.headers.get("payment-response")).toBe(
      first.headers.get("payment-response"),
    );
    expect(replay.headers.get("cache-control")).toBe("no-store");
    expect(gateway.events).toEqual(["verify", "upstream", "settle"]);
    expect(replay.headers.get("access-control-allow-origin")).toBe(origin);
    expect(replay.headers.get("access-control-allow-credentials")).toBe(
      credentials ? "true" : null,
    );
    const exposed = (replay.headers.get("access-control-expose-headers") ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase());
    // 服务端存在标记仍不足以让跨域浏览器读取，须同时显式开放该响应头。
    expect(exposed).toContain("idempotent-replayed");
    expect(exposed).toContain("payment-response");
  });
}

test("replay CORS keeps disallowed and missing origins isolated", async () => {
  const { app, gateway } = fixture();
  const headers = {
    "payment-signature": await signature(gateway.app),
  };
  for (const [index, caller] of ["https://denied.example", ""].entries()) {
    // Origin 参与网关幂等指纹；每个调用方各自重放，不能跨 Origin 复用同一缓存项。
    const callerHeaders = {
      ...headers,
      "idempotency-key": `denied-replay-${index}`,
      ...(caller ? { origin: caller } : {}),
    };
    const first = await app.request("/v1/echo", { headers: callerHeaders });
    expect(first.status).toBe(200);
    const replay = await app.request("/v1/echo", {
      headers: callerHeaders,
    });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.headers.get("access-control-allow-origin")).toBeNull();
    expect(replay.headers.get("access-control-expose-headers")).toBeNull();
    expect(replay.headers.get("vary")).toContain("Origin");
  }
  expect(gateway.events).toEqual([
    "verify",
    "upstream",
    "settle",
    "verify",
    "upstream",
    "settle",
  ]);
});

test("replay CORS preflight and unpaid challenges do not execute a payment", async () => {
  const { app, gateway } = fixture(true);
  const preflight = await app.request("/v1/echo", {
    method: "OPTIONS",
    headers: {
      origin,
      "access-control-request-method": "GET",
      "access-control-request-headers": "payment-signature, idempotency-key",
    },
  });
  expect(preflight.status).toBe(204);
  const unpaid = await app.request("/v1/echo", { headers: { origin } });
  expect(unpaid.status).toBe(402);
  expect(unpaid.headers.get("payment-required")).toBeTruthy();
  expect(unpaid.headers.get("idempotent-replayed")).toBeNull();
  expect(gateway.events).toEqual([]);
});
