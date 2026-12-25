import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessLogger } from "../src/logger.js";

test("access logging skips health probes and records a rejected POST", async () => {
  const logs: string[] = [];
  const app = new Hono();
  app.use(
    "*",
    createAccessLogger({}, (line) => logs.push(line)),
  );
  app.get("/healthz", (c) => c.text("ok"));

  for (const method of ["GET", "HEAD"]) {
    const response = await app.request("/healthz", { method });
    expect(response.status).toBe(200);
  }
  expect(logs).toEqual([]);

  const response = await app.request("/healthz", { method: "POST" });
  expect(response.status).toBe(404);
  expect(logs).toHaveLength(1);
  expect(JSON.parse(logs[0]!)).toMatchObject({
    method: "POST",
    path: "/healthz",
    status: 404,
  });
});
