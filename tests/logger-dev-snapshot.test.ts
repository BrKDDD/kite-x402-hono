import { expect, test } from "bun:test";
import { formatLogEntry, type AccessLogEntry } from "../src/logger.js";

const entry: AccessLogEntry = {
  timestamp: "2026-12-11T12:00:00.000Z",
  requestId: "req-1",
  method: "GET",
  path: "/status",
  status: 503,
  durationMs: 2.5,
  clientIp: "127.0.0.1",
  contentLength: null,
  userAgent: null,
};

test("dev formatting uses the same client IP for presence and sanitization", () => {
  let reads = 0;
  const observed: AccessLogEntry = {
    ...entry,
    get clientIp() {
      return ++reads === 1 ? "127.0.0.1" : null;
    },
  };

  const line = formatLogEntry(observed, "dev");
  expect(line).toContain("2.50ms (127.0.0.1) [req-1]");
  expect(reads).toBe(1);
});

test("dev formatting uses one status observation for color and text", () => {
  let reads = 0;
  const observed: AccessLogEntry = {
    ...entry,
    get status() {
      return ++reads === 1 ? 503 : 200;
    },
  };

  const line = formatLogEntry(observed, "dev");
  expect(line).toContain(process.env.NO_COLOR ? "503" : "\x1b[31m503\x1b[0m");
  expect(line).not.toContain("200 GET");
  expect(reads).toBe(1);
});

test("dev formatting preserves omitted IP and control character handling", () => {
  const absent = formatLogEntry({ ...entry, clientIp: null }, "dev");
  expect(absent).toEndWith("2.50ms [req-1]");
  const cleaned = formatLogEntry({ ...entry, clientIp: "local\npeer" }, "dev");
  expect(cleaned).toEndWith("2.50ms (local?peer) [req-1]");
});
