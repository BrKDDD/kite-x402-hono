import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessLogger, type AccessLogEntry } from "../src/logger.js";

test.each(["remove", "replace"])(
  "access logs retain the incoming user agent when downstream handlers %s it",
  async (operation) => {
    const app = new Hono();
    const logs: AccessLogEntry[] = [];
    app.use(
      "*",
      createAccessLogger({ format: "json" }, (line) => {
        logs.push(JSON.parse(line) as AccessLogEntry);
      }),
    );
    app.get("/example", (c) => {
      const headers = c.req.raw.headers;
      if (operation === "remove") headers.delete("user-agent");
      else headers.set("user-agent", "downstream/2.0");
      return c.json({ observed: headers.get("user-agent") });
    });

    const response = await app.request("/example", {
      headers: { "user-agent": "incoming-client/1.0" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      observed: operation === "remove" ? null : "downstream/2.0",
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      path: "/example",
      method: "GET",
      status: 200,
      userAgent: "incoming-client/1.0",
    });
  },
);
