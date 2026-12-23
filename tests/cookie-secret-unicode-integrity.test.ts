import { expect, test } from "bun:test";
import { SignedCookieManager } from "../src/middleware/cookie-session-store.js";

/**
 * Two UTF-16 strings that differ only by an unpaired surrogate encode to the
 * same UTF-8 bytes. HMAC keys are derived from UTF-8, so accepting such a
 * secret makes distinct configured secrets share one MAC key.
 */
const ILL_FORMED_SECRETS = [
  "a".repeat(31) + "\ud800",
  "a".repeat(31) + "\ud801",
  "\udc00" + "b".repeat(31),
  "x".repeat(28) + "\ud800\udc00".slice(0, 1) + "tail",
  "a".repeat(30) + "\ud800\ud800",
];

test("constructor rejects secrets that do not round-trip through UTF-8", () => {
  for (const secret of ILL_FORMED_SECRETS) {
    expect(Buffer.byteLength(secret)).toBeGreaterThanOrEqual(32);
    expect(() => new SignedCookieManager(secret)).toThrow(
      "Session secret must be well-formed Unicode",
    );
  }
});

test("distinct ill-formed secrets cannot share one HMAC key", () => {
  const first = ILL_FORMED_SECRETS[0]!;
  const second = ILL_FORMED_SECRETS[1]!;
  // The bug: both construct successfully and interoperate because createHmac
  // replaces each unpaired surrogate with U+FFFD when encoding the key.
  expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  expect(() => new SignedCookieManager(first)).toThrow(
    "Session secret must be well-formed Unicode",
  );
  expect(() => new SignedCookieManager(second)).toThrow(
    "Session secret must be well-formed Unicode",
  );
});

test("non-string secrets are rejected with the fixed diagnostic", () => {
  for (const secret of [null, undefined, 42, {}, ["a".repeat(32)]]) {
    expect(() => new SignedCookieManager(secret as unknown as string)).toThrow(
      "Session secret must be well-formed Unicode",
    );
  }
});

test("well-formed multibyte secrets still sign and verify byte-exactly", () => {
  const manager = new SignedCookieManager("\u{1F600}".repeat(8));
  const token = manager.sign("account-\uFFFD");
  expect(manager.verify(token)).toBe("account-\uFFFD");
});
