import { expect, test } from "bun:test";
import { Hono } from "hono";
import { corsAllowlistValidator } from "../src/middleware/corsAllowlistValidator.js";

test("preflight 204 preserves outer middleware headers and accepts empty ACRH", async () => {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.header("X-Request-ID", "req-preflight-204");
    await next();
  });
  app.use(
    "*",
    corsAllowlistValidator({ allowedDomains: ["https://app.example"] }),
  );

  const normal = await app.request("/v1/echo", {
    method: "OPTIONS",
    headers: {
      origin: "https://app.example",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    },
  });
  expect(normal.status).toBe(204);
  expect(await normal.text()).toBe("");
  expect(normal.headers.get("x-request-id")).toBe("req-preflight-204");

  const emptyAcrh = await app.request("/v1/echo", {
    method: "OPTIONS",
    headers: {
      origin: "https://app.example",
      "access-control-request-method": "POST",
      "access-control-request-headers": "   ",
    },
  });
  expect(emptyAcrh.status).toBe(204);
  expect(emptyAcrh.headers.get("x-request-id")).toBe("req-preflight-204");
});

test("strips upstream Access-Control-* headers even on responses with immutable Headers", async () => {
  const app = new Hono();
  app.use(
    "*",
    corsAllowlistValidator({ allowedDomains: ["https://app.example"] }),
  );
  app.get("/immutable", () => {
    const res = new Response("upstream", {
      status: 200,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
    const denyMutate = () => {
      throw new TypeError("Headers are immutable");
    };
    Object.defineProperty(res.headers, "delete", { value: denyMutate });
    Object.defineProperty(res.headers, "set", { value: denyMutate });
    return res;
  });

  const denied = await app.request("/immutable", {
    headers: { origin: "https://evil.example" },
  });
  expect(denied.status).toBe(200);
  expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  expect(denied.headers.get("vary")).toContain("Origin");

  const allowed = await app.request("/immutable", {
    headers: { origin: "https://app.example" },
  });
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get("access-control-allow-origin")).toBe(
    "https://app.example",
  );
});
