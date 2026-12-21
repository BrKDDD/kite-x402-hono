import { expect, test } from "bun:test";
import { formatLogEntry, type AccessLogEntry } from "../src/logger.js";

const entry: AccessLogEntry = {
  timestamp: "2026-10-19T12:00:00.000Z",
  requestId: "req-12345",
  method: "GET",
  path: "/status",
  status: 200,
  durationMs: 14.52,
  clientIp: null,
  contentLength: 42,
  userAgent: "example-client",
};

test("JSON access records survive Unicode-aware line splitting", () => {
  const input = {
    ...entry,
    userAgent: "client\u0085test",
    path: "/one\u2028two\u2029three",
  };
  const line = formatLogEntry(input, "json");
  const records = line.split(/[\r\n\u0085\u2028\u2029]/);
  expect(records).toHaveLength(1);
  expect(JSON.parse(records[0]!)).toEqual(input);
});

test("ordinary JSON access records and literal escape sequences remain unchanged", () => {
  const input = { ...entry, userAgent: "client\\u2028test — 示例" };
  expect(formatLogEntry(input, "json")).toBe(JSON.stringify(input));
});
