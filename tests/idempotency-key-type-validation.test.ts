import { expect, test } from "bun:test";
import { IdempotencyCache } from "../src/index.js";

const nonStrings: unknown[] = [
  123,
  1n,
  true,
  Symbol("key"),
  ["abc"],
  { toString: () => "abc" },
  new String("abc"),
  () => "abc",
];

test("validateKey rejects every non-string value without coercing or throwing", () => {
  const cache = new IdempotencyCache();
  const observations = nonStrings.map((value) => {
    try {
      return { accepted: cache.validateKey(value as string), threw: false };
    } catch {
      return { accepted: false, threw: true };
    }
  });
  expect(observations).toEqual(
    nonStrings.map(() => ({ accepted: false, threw: false })),
  );
});

test("validateKey keeps accepting primitive keys and rejecting empty values", () => {
  const cache = new IdempotencyCache();
  for (const key of [
    "a",
    "idem-12345",
    "user:1:job:abc_xyz.99",
    "A".repeat(128),
  ])
    expect(cache.validateKey(key)).toBe(true);
  for (const key of ["", "a".repeat(129), "key with space", null, undefined])
    expect(cache.validateKey(key)).toBe(false);
});
