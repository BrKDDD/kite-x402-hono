import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";

test.each([
  "https://gateway.example/.",
  "https://gateway.example/api/..",
  "https://gateway.example/api/../",
  "https://gateway.example/%2e",
  "https://gateway.example/api/%2E%2e",
  "http://127.0.0.1:8080/diagnostics/..",
])("rejects a supplied path normalized to the root at %s", async (origin) => {
  expect(new URL(origin).pathname).toBe("/");
  const requests: string[] = [];
  await expect(
    probeService({ origin, expectedNetwork: "testnet" }, async (url) => {
      requests.push(url);
      return new Response(null, { status: 404 });
    }),
  ).rejects.toThrow("without credentials, path, query or fragment");
  expect(requests).toEqual([]);
});

test.each([
  "https://gateway.example",
  "https://gateway.example/",
  "HTTPS://GATEWAY.EXAMPLE:443/",
  "http://localhost:8080/",
  "http://[::1]:8080",
])("accepts an origin with an optional root slash at %s", async (origin) => {
  const requests: string[] = [];
  const report = await probeService(
    { origin, expectedNetwork: "testnet" },
    async (url) => {
      requests.push(url);
      return new Response(null, { status: 404 });
    },
  );
  const base = new URL(origin).origin;
  expect(requests).toEqual([
    `${base}/healthz`,
    `${base}/readyz`,
    `${base}/.well-known/x402`,
  ]);
  expect(report.checks.map((check) => check.code)).toEqual([
    "http_error",
    "http_error",
    "http_error",
  ]);
});
