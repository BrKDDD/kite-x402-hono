import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";

test.each([
  "https:gateway.example",
  "https:/healthz",
  "https:///gateway.example",
  "https:\\gateway.example",
  "https:/\\gateway.example",
  "http:localhost:8080",
])(
  "rejects malformed authority separators before fetching %s",
  async (origin) => {
    const requests: string[] = [];
    await expect(
      probeService({ origin, expectedNetwork: "testnet" }, async (url) => {
        requests.push(url);
        return new Response(null, { status: 404 });
      }),
    ).rejects.toThrow("Supply a valid service HTTP(S) origin.");
    expect(requests).toEqual([]);
  },
);

test.each([
  ["HTTPS://Gateway.Example:8443/", "https://gateway.example:8443"],
  ["HTTP://localhost:8080", "http://localhost:8080"],
  ["http://[::1]:8080/", "http://[::1]:8080"],
])(
  "preserves explicit service authorities for %s",
  async (origin, expected) => {
    const requests: string[] = [];
    const report = await probeService(
      { origin, expectedNetwork: "testnet" },
      async (url) => {
        requests.push(url);
        return new Response(null, { status: 404 });
      },
    );
    expect(requests).toEqual([
      `${expected}/healthz`,
      `${expected}/readyz`,
      `${expected}/.well-known/x402`,
    ]);
    expect(report.checks.every((check) => check.code === "http_error")).toBe(
      true,
    );
  },
);
