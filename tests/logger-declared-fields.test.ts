import { expect, test } from "bun:test";
import { formatLogEntry, type AccessLogEntry } from "../src/logger.js";

const expected: AccessLogEntry = {
  timestamp: "2026-10-19T12:00:00.000Z",
  requestId: "probe-42",
  method: "GET",
  path: "/readyz",
  status: 503,
  durationMs: 1.25,
  clientIp: null,
  contentLength: null,
  userAgent: null,
};

test("JSON access logs retain request IDs and statuses from class getters", () => {
  let requestIdReads = 0;
  let statusReads = 0;
  class ProbeEntry implements AccessLogEntry {
    timestamp = expected.timestamp;
    method = expected.method;
    path = expected.path;
    durationMs = expected.durationMs;
    clientIp = null;
    contentLength = null;
    userAgent = null;

    get requestId() {
      requestIdReads++;
      return "probe-42";
    }

    get status() {
      statusReads++;
      return 503;
    }
  }

  const output = formatLogEntry(new ProbeEntry(), "json");
  expect(JSON.parse(output)).toEqual(expected);
  expect(requestIdReads).toBe(1);
  expect(statusReads).toBe(1);
});

test("JSON access logs retain nonenumerable declared fields", () => {
  const entry = { ...expected, contentLength: 0 };
  Object.defineProperty(entry, "contentLength", { enumerable: false });
  Object.defineProperty(entry, "path", { enumerable: false });

  expect(JSON.parse(formatLogEntry(entry, "json"))).toEqual({
    ...expected,
    contentLength: 0,
  });
});

test("plain access log entries retain their existing JSON representation", () => {
  expect(formatLogEntry(expected, "json")).toBe(JSON.stringify(expected));
});

test("JSON access logs retain extension fields and custom serializers", () => {
  const extended = { ...expected, region: "local-test" };
  expect(formatLogEntry(extended, "json")).toBe(JSON.stringify(extended));
  const custom = {
    ...extended,
    toJSON(key: string) {
      return { key, region: this.region };
    },
  };
  expect(formatLogEntry(custom, "json")).toBe(JSON.stringify(custom));
});

test("structural and custom JSON access logs keep Unicode line boundaries escaped", () => {
  const requestId = "probe\u0085part\u2028line\u2029section";
  const structural = { ...expected, requestId };
  Object.defineProperty(structural, "requestId", { enumerable: false });
  const custom = {
    ...expected,
    toJSON() {
      return { requestId };
    },
  };
  for (const entry of [structural, custom]) {
    const output = formatLogEntry(entry, "json");
    expect(output).not.toMatch(/[\u0085\u2028\u2029]/);
    expect(JSON.parse(output).requestId).toBe(requestId);
  }
});
