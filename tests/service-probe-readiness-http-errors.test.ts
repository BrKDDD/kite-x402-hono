import { expect, test } from "bun:test";
import { probeService } from "../src/index.js";
import { harness } from "./helpers.js";

test.each([
  "<html>private upstream error</html>",
  "[]",
  '{"ok":false,"error":"custom_upstream_error"}',
])(
  "keeps a generic readiness 503 when its body is not a gateway diagnostic",
  async (body) => {
    const { app } = harness();
    const report = await probeService(
      { origin: "https://gateway.example", expectedNetwork: "testnet" },
      async (url) => {
        const path = new URL(url).pathname;
        return path === "/readyz"
          ? new Response(body, { status: 503 })
          : app.request(path);
      },
    );
    expect(report.ok).toBe(false);
    expect(report.checks.map((check) => check.code)).toEqual([
      "ok",
      "http_error",
      "ok",
    ]);
    expect(report.checks[1]?.status).toBe(503);
    expect(JSON.stringify(report)).not.toContain(body);
  },
);
