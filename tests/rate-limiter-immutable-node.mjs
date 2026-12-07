import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { Hono } from "hono";
import {
  adaptiveRateLimiter,
  createRateLimiterMiddleware,
} from "../dist/index.js";

function fixture(kind, handler) {
  const app = new Hono();
  const errors = [];
  app.onError((error, c) => {
    errors.push(error.name);
    return c.text("unexpected middleware error", 500);
  });
  app.use(
    kind === "sliding"
      ? adaptiveRateLimiter({
          maxRequests: 1,
          keyGenerator: () => "node-client",
        })
      : createRateLimiterMiddleware({
          capacity: 1,
          refillRatePerSec: 0.000000001,
          keyExtractor: () => "node-client",
        }),
  );
  app.get("/", handler);
  return { app, errors };
}

for (const kind of ["sliding", "token"]) {
  test(`${kind} limiter supports Node native redirect header guards`, async () => {
    // 构造响应不会访问 Location，也不跟随重定向。
    const location = "https://example.invalid/not-contacted";
    const upstream = Response.redirect(location, 307);
    assert.throws(() => upstream.headers.set("x-check", "denied"), TypeError);
    const { app, errors } = fixture(kind, () => upstream);
    const response = await app.request("/");
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), location);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.get("x-ratelimit-limit"), "1");
    assert.equal(response.headers.get("x-ratelimit-remaining"), "0");
    assert.deepEqual(errors, []);
  });

  test(`${kind} limiter preserves a real Node fetched response`, async () => {
    let calls = 0;
    const server = createServer((_, response) => {
      calls++;
      response.writeHead(202, {
        "Content-Type": "text/plain",
        "X-Upstream": "native-loopback",
        "X-RateLimit-Limit": "999",
        "X-RateLimit-Remaining": "999",
      });
      response.end("real loopback body");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { port } = server.address();
      const { app, errors } = fixture(kind, async () => {
        const upstream = await fetch(`http://127.0.0.1:${port}/`);
        assert.throws(
          () => upstream.headers.set("x-check", "denied"),
          TypeError,
        );
        return upstream;
      });
      const response = await app.request("/");
      assert.equal(response.status, 202);
      assert.equal(await response.text(), "real loopback body");
      assert.equal(response.headers.get("x-upstream"), "native-loopback");
      assert.equal(response.headers.get("x-ratelimit-limit"), "1");
      assert.equal(response.headers.get("x-ratelimit-remaining"), "0");
      const denied = await app.request("/");
      assert.equal(denied.status, 429);
      assert.equal(denied.headers.get("cache-control"), "no-store");
      assert.equal(calls, 1);
      assert.deepEqual(errors, []);
    } finally {
      // 原版失败也必须关闭连接与服务器，避免对照回放遗留监听。
      server.closeAllConnections();
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
}
