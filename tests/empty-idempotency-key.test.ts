import { expect, test } from "bun:test";
import { IdempotencyCache } from "../src/idempotency.js";
import { harness, signature } from "./helpers.js";

test("explicit blank idempotency headers are rejected before payment verification", async () => {
  const cache = new IdempotencyCache();
  const { app, events } = harness({ idempotencyCache: cache });
  const observations = [];
  for (const value of ["", "   ", "\t \t"]) {
    const request = new Request("http://localhost/v1/echo", {
      headers: { "idempotency-key": value },
    });
    // Headers 会规范化首尾空白；空值仍是显式存在的字段，不能按缺省处理。
    expect(request.headers.has("idempotency-key")).toBe(true);
    expect(request.headers.get("idempotency-key")).toBe("");
    const response = await app.fetch(request);
    observations.push({
      status: response.status,
      error: (await response.json()).error,
    });
  }
  expect({ observations, events, entries: cache.size() }).toEqual({
    observations: Array.from({ length: 3 }, () => ({
      status: 400,
      error: "invalid_idempotency_key",
    })),
    events: [],
    entries: 0,
  });
});

test("signed HTTP retries with an empty key never reach upstream or settlement", async () => {
  const cache = new IdempotencyCache();
  const { app, events } = harness({ idempotencyCache: cache });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });
  try {
    const url = new URL("/v1/echo", server.url);
    const credential = await signature(app, url.href);
    const statuses = [];
    // 真实localhost传输确认空字段没有在HTTP边界被当作缺失字段；结算端仅为项目mock。
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch(url, {
        headers: {
          "idempotency-key": "",
          "payment-signature": credential,
        },
      });
      statuses.push(response.status);
      await response.arrayBuffer();
    }
    expect({ statuses, events, entries: cache.size() }).toEqual({
      statuses: [400, 400],
      events: [],
      entries: 0,
    });
  } finally {
    await server.stop(true);
  }
});

test("omitting an optional key preserves ordinary paid requests", async () => {
  const cache = new IdempotencyCache();
  const { app, events } = harness({ idempotencyCache: cache });
  const credential = await signature(app);
  const request = () =>
    new Request("http://localhost/v1/echo", {
      headers: { "payment-signature": credential },
    });
  expect(request().headers.has("idempotency-key")).toBe(false);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await app.fetch(request());
    expect(response.status).toBe(200);
    expect(response.headers.has("idempotent-replayed")).toBe(false);
    await response.arrayBuffer();
  }
  expect(events).toEqual([
    "verify",
    "upstream",
    "settle",
    "verify",
    "upstream",
    "settle",
  ]);
  expect(cache.size()).toBe(0);
});

test("valid keys retain exact replay and changed-request conflict behavior", async () => {
  const cache = new IdempotencyCache();
  const { app, events } = harness({ idempotencyCache: cache });
  const headers = {
    "idempotency-key": "valid-._:~key",
    "payment-signature": await signature(app),
  };
  const first = await app.request("/v1/echo", { headers });
  expect(first.status).toBe(200);
  const body = await first.text();
  const replay = await app.request("/v1/echo", { headers });
  expect(replay.status).toBe(200);
  expect(replay.headers.get("idempotent-replayed")).toBe("true");
  expect(await replay.text()).toBe(body);
  const changed = await app.request("/v1/other", { headers });
  expect(changed.status).toBe(409);
  expect(await changed.json()).toEqual({ error: "idempotency_conflict" });
  expect(events).toEqual(["verify", "upstream", "settle"]);
  expect(cache.size()).toBe(1);
});
