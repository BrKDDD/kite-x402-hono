import { expect, test } from "bun:test";
import { Hono } from "hono";
import {
  adaptiveRateLimiter,
  createRateLimiterMiddleware,
} from "../src/index.js";

const kinds = ["sliding", "token"] as const;

function fixture(kind: (typeof kinds)[number], readonly = false) {
  const app = new Hono();
  let errors = 0;
  let calls = 0;
  let mutationAttempts = 0;
  app.onError((_, c) => {
    errors++;
    return c.text("unexpected middleware error", 500);
  });
  app.use(
    kind === "sliding"
      ? adaptiveRateLimiter({
          maxRequests: 1,
          keyGenerator: () => "trusted-client",
        })
      : createRateLimiterMiddleware({
          capacity: 1,
          refillRatePerSec: 0.000000001,
          keyExtractor: () => "trusted-client",
        }),
  );
  app.get("/", () => {
    calls++;
    const response = new Response("proxied body", {
      status: 202,
      headers: {
        "Content-Type": "text/plain",
        "X-Upstream": "preserved",
        "X-RateLimit-Limit": "999",
        "X-RateLimit-Remaining": "999",
        "Set-Cookie": "fixture=opaque; HttpOnly",
      },
    });
    if (readonly) {
      // Bun 与 Node 对 Headers guard 的实现不同；此夹具固定只读契约。
      // 真实 Node fetch/redirect 的独立回归另验证原生 guard。
      Object.defineProperty(response.headers, "set", {
        value: () => {
          mutationAttempts++;
          throw new TypeError("Headers are immutable");
        },
      });
    }
    return response;
  });
  return { app, observed: () => ({ errors, calls, mutationAttempts }) };
}

for (const kind of kinds) {
  test(`${kind} limiter preserves readonly downstream responses`, async () => {
    const { app, observed } = fixture(kind, true);
    const response = await app.request("/");
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("proxied body");
    expect(response.headers.get("x-upstream")).toBe("preserved");
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.get("set-cookie")).toBe("fixture=opaque; HttpOnly");
    expect(response.headers.get("x-ratelimit-limit")).toBe("1");
    expect(response.headers.get("x-ratelimit-remaining")).toBe("0");
    if (kind === "token") {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-ratelimit-reset")).not.toBeNull();
    }
    expect(observed()).toEqual({ errors: 0, calls: 1, mutationAttempts: 0 });
  });

  test(`${kind} limiter replaces stale budgets on mutable responses`, async () => {
    const { app, observed } = fixture(kind);
    const response = await app.request("/");
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("proxied body");
    expect(response.headers.get("x-ratelimit-limit")).toBe("1");
    expect(response.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(observed()).toEqual({ errors: 0, calls: 1, mutationAttempts: 0 });
  });

  test(`${kind} limiter still rejects exhausted clients before downstream`, async () => {
    const { app, observed } = fixture(kind);
    expect((await app.request("/")).status).toBe(202);
    const denied = await app.request("/");
    expect(denied.status).toBe(429);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect(denied.headers.get("x-ratelimit-limit")).toBe("1");
    expect(denied.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(Number(denied.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(observed()).toEqual({ errors: 0, calls: 1, mutationAttempts: 0 });
  });
}
