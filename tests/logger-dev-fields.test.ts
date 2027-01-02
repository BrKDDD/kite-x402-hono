import { strict as assert } from "node:assert";
import { test } from "bun:test";
import { type AccessLogEntry, formatLogEntry } from "../src/logger.js";

const entry: AccessLogEntry = {
  timestamp: "now",
  requestId: "id",
  method: "GET",
  path: "/商品/🚲",
  status: 200,
  durationMs: 1,
  clientIp: null,
  contentLength: null,
  userAgent: null,
};

test("dev logs keep readable Unicode and replace control ranges", () => {
  const bytes = Array.from({ length: 256 }, (_, i) => i);
  const chars = String.fromCharCode(...bytes);
  const visible = chars.slice(32, 127);
  const suffix = chars.slice(160);
  const path = entry.path + chars + "\u2028\u2029";
  const line = formatLogEntry({ ...entry, path }, "dev");
  const expected = "?".repeat(32) + visible + "?".repeat(33) + suffix + "??";
  assert.ok(line.includes(`GET ${entry.path}${expected} - 1.00ms [id]`));
  const json = formatLogEntry({ ...entry, path }, "json");
  assert.equal(JSON.parse(json).path, path);
});

test("dev cleanup applies independently to every displayed text field", () => {
  const line = formatLogEntry(
    {
      ...entry,
      timestamp: "now\n",
      method: "GET\r",
      path: "/a\tb",
      clientIp: "ip\u0085",
      requestId: "id\u2029",
    },
    "dev",
  );
  assert.ok(line.startsWith("[now?] "));
  assert.ok(line.endsWith("GET? /a?b - 1.00ms (ip?) [id?]"));
});
