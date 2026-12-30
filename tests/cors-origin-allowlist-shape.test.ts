import { expect, test } from "bun:test";
import { isValidCorsOrigin } from "../src/index.js";

const malformedAllowlists: unknown[] = [
  "https://kite.ai",
  "https://kite.ai/",
  "*",
  null,
  undefined,
  { includes: () => true },
  new Set(["https://kite.ai"]),
  { length: 1, 0: "https://kite.ai" },
];

test("isValidCorsOrigin fails closed for malformed allowlist shapes", () => {
  const observations = malformedAllowlists.map((allowed) => {
    try {
      return {
        result: isValidCorsOrigin("https://kite.ai", allowed as string[]),
        threw: false,
      };
    } catch {
      return { result: null, threw: true };
    }
  });
  expect(observations).toEqual(
    malformedAllowlists.map(() => ({ result: false, threw: false })),
  );
});

test("isValidCorsOrigin keeps exact, wildcard and credential semantics", () => {
  expect(isValidCorsOrigin("https://kite.ai", ["https://kite.ai"])).toBe(true);
  expect(isValidCorsOrigin("https://kite.ai", ["https://kite.ai"], true)).toBe(
    true,
  );
  expect(isValidCorsOrigin("https://kite.ai", ["*"])).toBe(true);
  expect(isValidCorsOrigin("https://kite.ai", ["*"], true)).toBe(false);
  expect(isValidCorsOrigin("https://evil.example", ["https://kite.ai"])).toBe(
    false,
  );
  expect(isValidCorsOrigin("https://kite.ai/path", ["*"])).toBe(false);
});
