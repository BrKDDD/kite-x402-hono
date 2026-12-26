import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessLogger, type AccessLogEntry } from "../src/logger.js";

test("access logs retain the incoming method when downstream replaces the request", async () => {
  const app = new Hono();
  const logs: string[] = [];
  app.use(
    "*",
    createAccessLogger({}, (line) => logs.push(line)),
  );
  app.use("*", async (c, next) => {
    c.req.raw = new Request(c.req.url, { method: "PUT" });
    await next();
  });
  app.post("/items", (c) => c.text(c.req.method, 202));

  const response = await app.request("/items", { method: "POST" });
  expect(response.status).toBe(202);
  expect(await response.text()).toBe("PUT");
  expect(logs).toHaveLength(1);
  const entry = JSON.parse(logs[0]!) as AccessLogEntry;
  expect(entry).toMatchObject({ method: "POST", path: "/items", status: 202 });
});
