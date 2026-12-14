import { expect, test } from "bun:test";
import { formatLogEntry, type AccessLogEntry } from "../src/logger.js";

const entry: AccessLogEntry = {
  timestamp: "2026-10-19T12:00:00.000Z",
  requestId: "req-1",
  method: "GET",
  path: "/docs/東京\u2028page\u2029end",
  status: 200,
  durationMs: 2,
  clientIp: null,
  contentLength: null,
  userAgent: null,
};

test("Unicode line and paragraph separators cannot split a dev access record", () => {
  const line = formatLogEntry(entry, "dev");
  expect(line.split(/\r\n|[\n\r\u2028\u2029]/u)).toHaveLength(1);
  expect(line).toContain("GET /docs/東京?page?end - 2.00ms");
  expect(line).toEndWith("[req-1]");
});

test("JSON access logs retain the original Unicode path", () => {
  expect(JSON.parse(formatLogEntry(entry, "json"))).toEqual(entry);
});
