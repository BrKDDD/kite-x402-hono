import { expect, test } from "bun:test";
import { shouldCompress } from "../src/index.js";

test.each([
  "Application/JSON; Charset=UTF-8",
  "  TEXT/PLAIN  ",
  "application/problem+JSON",
  "Application/Vnd.Kite+JSON; charset=utf-8",
  "text/x-c++",
  "application/json-seq",
  "application/x-ndjson",
  "application/javascript",
])("recognizes compressible media type %s", (mediaType) => {
  expect(shouldCompress(1024, mediaType)).toBe(true);
  expect(shouldCompress(1023, mediaType)).toBe(false);
});

test.each([
  "application/octet-stream; name=report.json",
  "application/zip; filename=archived-text",
  "image/png; label=javascript",
])("ignores file names and parameters in %s", (mediaType) => {
  expect(shouldCompress(2048, mediaType)).toBe(false);
});

test.each([
  "",
  "   ",
  "; charset=utf-8",
  "application/",
  "/json",
  "application",
  "text/",
  "text/   ; charset=utf-8",
  "text/plain/extra",
  "text/plain, image/png",
  "text/with space",
  "report+json",
  "/problem+json",
  "bad type/problem+json",
  "application/problem/extra+json",
  "application/+json",
])("does not compress malformed or empty media type %j", (mediaType) => {
  expect(shouldCompress(2048, mediaType)).toBe(false);
});

test("omitted media type retains the JSON default", () => {
  expect(shouldCompress(1024)).toBe(true);
});
