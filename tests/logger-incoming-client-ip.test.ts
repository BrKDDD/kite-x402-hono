import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessLogger, type AccessLogEntry } from "../src/logger.js";

test.each(["replace", "remove"])(
  "default access logging retains the incoming client IP when handlers %s forwarding headers",
  async (operation) => {
    const app = new Hono();
    const logs: string[] = [];
    app.use(createAccessLogger({}, (line) => logs.push(line)));
    app.get("/example", (c) => {
      const headers = c.req.raw.headers;
      if (operation === "replace") {
        headers.set("x-forwarded-for", "192.0.2.99");
      } else {
        headers.delete("x-forwarded-for");
      }
      return c.text("accepted", 202);
    });

    const response = await app.request("/example", {
      headers: { "x-forwarded-for": "198.51.100.7, 192.0.2.1" },
    });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("accepted");
    expect(logs).toHaveLength(1);
    const entry = JSON.parse(logs[0]!) as AccessLogEntry;
    expect(entry.clientIp).toBe("198.51.100.7");
    expect(entry.status).toBe(202);
  },
);

test("custom client IP resolvers still observe the completed handler", async () => {
  const app = new Hono();
  const logs: string[] = [];
  let handlerCompleted = false;
  app.use(
    createAccessLogger(
      {},
      (line) => logs.push(line),
      () => (handlerCompleted ? "192.0.2.10" : null),
    ),
  );
  app.get("/example", (c) => {
    handlerCompleted = true;
    return c.text("ok");
  });

  const response = await app.request("/example", {
    headers: { "x-forwarded-for": "198.51.100.7" },
  });
  expect(response.status).toBe(200);
  expect(logs).toHaveLength(1);
  expect(JSON.parse(logs[0]!).clientIp).toBe("192.0.2.10");
});

test("opt-in logging records a null client IP when a custom resolver fails", async () => {
  const app = new Hono();
  const logs: string[] = [];
  app.use(
    createAccessLogger(
      { logOnClientIpError: true },
      (line) => logs.push(line),
      () => {
        throw new Error("Address lookup unavailable");
      },
    ),
  );
  app.get("/example", (c) => c.text("accepted", 202));

  const response = await app.request("/example", {
    headers: { "x-forwarded-for": "198.51.100.7" },
  });
  expect(response.status).toBe(202);
  expect(await response.text()).toBe("accepted");
  expect(logs).toHaveLength(1);
  expect(JSON.parse(logs[0]!)).toMatchObject({
    clientIp: null,
    method: "GET",
    path: "/example",
    status: 202,
  });
});
