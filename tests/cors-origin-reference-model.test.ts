import { describe, expect, test } from "bun:test";
import { matchSubdomainOrigin } from "../src/middleware/dynamic-cors.js";
import {
  isSerializedOrigin,
  isValidCorsOrigin,
} from "../src/middleware/cors-preflight-guard.js";

/**
 * Independent model: a serialized HTTP(S) origin is exactly scheme + "://" +
 * serialized host. It uses URL's parsed fields instead of its `origin`
 * property, so it does not copy the production comparison.
 */
function referenceSerializedOrigin(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== "/"
  )
    return false;
  return value === `${parsed.protocol}//${parsed.host}`;
}

/** Structural model for the fixed allowlist /(?:[a-z]+\.)?kite\.ai/. */
function referenceSubdomainOrigin(origin: string): boolean {
  if (!referenceSerializedOrigin(origin) || !origin.startsWith("https://"))
    return false;
  const host = new URL(origin).hostname;
  return host === "kite.ai" || /^[a-z]+\.kite\.ai$/.test(host);
}

const pinnedOrigins = [
  ["", false],
  ["null", false],
  ["https://example.com", true],
  ["https://example.com/", false],
  ["https://example.com:443", false],
  ["https://example.com:8443", true],
  ["http://localhost", true],
  ["http://127.0.0.1:8080", true],
  ["https://[::1]", true],
  ["https://[::1]:443", false],
  ["https://EXAMPLE.com", false],
  ["HTTP://example.com", false],
  ["ws://example.com", false],
  ["https://user@example.com", false],
  ["https://example.com?x=1", false],
  ["https://example.com#f", false],
  ["https://example.com.", true],
  ["https://例え.テスト", false],
  ["https://example.com:99999", false],
] as const;

describe("CORS origin reference models", () => {
  test("serialized origin acceptance agrees with pinned cases and the URL-field model", () => {
    for (const [value, expected] of pinnedOrigins) {
      expect(isSerializedOrigin(value)).toBe(expected);
      expect(referenceSerializedOrigin(value)).toBe(expected);
    }
  });

  test("a scheme/host/port/suffix cross product agrees with the independent model", () => {
    const schemes = ["http", "https", "ws", "HTTP"];
    const hosts = [
      "example.com",
      "EXAMPLE.com",
      "127.0.0.1",
      "[::1]",
      "example.com.",
    ];
    const ports = ["", ":80", ":443", ":8443", ":99999"];
    const suffixes = ["", "/", "?x=1", "#f"];
    let checked = 0;
    for (const scheme of schemes)
      for (const host of hosts)
        for (const port of ports)
          for (const suffix of suffixes) {
            const value = `${scheme}://${host}${port}${suffix}`;
            expect(isSerializedOrigin(value)).toBe(
              referenceSerializedOrigin(value),
            );
            checked++;
          }
    expect(checked).toBe(400);
  });

  test("allowlist and credential decisions match the reference admission rule", () => {
    const allowlists: string[][] = [
      [],
      ["*"],
      ["https://example.com"],
      ["https://example.com", "*"],
    ];
    for (const [origin] of pinnedOrigins)
      for (const allowed of allowlists)
        for (const credentials of [false, true]) {
          const reference =
            referenceSerializedOrigin(origin) &&
            (allowed.includes(origin) ||
              (!credentials && allowed.includes("*")));
          expect(isValidCorsOrigin(origin, allowed, credentials)).toBe(
            reference,
          );
        }
  });

  test("subdomain matching matches hostname structure without consuming regex state", () => {
    const pattern = /(?:[a-z]+\.)?kite\.ai/g;
    pattern.lastIndex = 3;
    const origins = [
      "https://kite.ai",
      "https://app.kite.ai",
      "https://deep.app.kite.ai",
      "https://APP.kite.ai",
      "https://app.kite.ai:443",
      "https://app.kite.ai:8443",
      "https://app.kite.ai/path",
      "https://app.kite.ai?x=1",
      "https://evil-kite.ai",
      "https://app.kite.ai.evil.com",
      "http://app.kite.ai",
      "null",
    ];
    for (const origin of origins) {
      expect(matchSubdomainOrigin(origin, pattern)).toBe(
        referenceSubdomainOrigin(origin),
      );
      expect(pattern.lastIndex).toBe(3);
    }
  });
});
