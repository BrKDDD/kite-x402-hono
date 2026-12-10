import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createAccessLogger } from "../src/logger.js";

test.each([
  ["9007199254740993", null],
  ["9007199254740991", Number.MAX_SAFE_INTEGER],
  ["0", 0],
] as const)(
  "access log represents Content-Length %s without rounding",
  async (contentLength, expected) => {
    const logs: string[] = [];
    const app = new Hono();
    app.use(
      "*",
      createAccessLogger({}, (line) => logs.push(line)),
    );
    // Hono dispatches HEAD through the matching GET route.
    app.get(
      "/download",
      () =>
        new Response(null, { headers: { "content-length": contentLength } }),
    );

    const response = await app.request("/download", { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(contentLength);
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0]!).contentLength).toBe(expected);
  },
);
