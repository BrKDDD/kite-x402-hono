import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { SignedCookieManager } from "../src/index.js";

/**
 * Independent reference model for the SignedCookieManager contract.
 *
 * Every expected value here is derived independently of the production
 * sign()/verify() methods: MACs are recomputed with node:crypto directly,
 * well-formedness is decided by a separate UTF-16 scan, and token splitting
 * is performed by a hand-written last-dot search. The model is then
 * cross-checked against production across a matrix of keys, values, and
 * tampering cases.
 *
 * The returned string of verify() is part of the security contract: it must be
 * byte-for-byte the value that was authenticated. A path that returns a
 * different but UTF-8-equivalent string under a valid MAC would let a caller
 * authenticate one identity and receive another (issue #259). The model pins
 * that identity property explicitly.
 */

const SECRET_A = "kite-session-secret-of-at-least-32-bytes";
const SECRET_B = "b".repeat(40);

/** Independent HMAC-SHA256 over the UTF-8 bytes of value, base64url encoded. */
function referenceMac(secret: string, value: string): string {
  return createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(Buffer.from(value, "utf8"))
    .digest("base64url");
}

/** Independent UTF-16 well-formedness check (paired surrogates only). */
function referenceWellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)!;
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= value.length) return false;
      const next = value.charCodeAt(i + 1)!;
      if (next < 0xdc00 || next > 0xdfff) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** Independent last-dot split, mirroring the documented token layout. */
function referenceSplit(token: string): { value: string; mac: string } | null {
  let dot = -1;
  for (let i = 0; i < token.length; i++) {
    if (token[i] === ".") dot = i;
  }
  if (dot === -1) return null;
  return { value: token.slice(0, dot), mac: token.slice(dot + 1) };
}

/** Build a well-formed token entirely from the independent model. */
function referenceToken(secret: string, value: string): string {
  return `${value}.${referenceMac(secret, value)}`;
}

const VALUES: readonly string[] = [
  "",
  "session-1",
  "value.with.dots",
  "a.b.c.d",
  "caf\u00e9",
  "cafe\u0301",
  "emoji-\u{1F600}",
  "literal-\uFFFD",
  "dots..everywhere.",
];

const ILL_FORMED: readonly string[] = [
  "account-\uD800",
  "account-\uDC00",
  "\uD800tail",
  "a\uD800b\uDC00c",
  "\uDFFF",
  "\uD800\uD800",
  "\uDC00\uDC00",
];

describe("SignedCookieManager — independent reference model", () => {
  test("sign() emits exactly the independently recomputed token", () => {
    for (const secret of [SECRET_A, SECRET_B]) {
      const manager = new SignedCookieManager(secret);
      for (const value of VALUES) {
        expect(referenceWellFormed(value)).toBe(true);
        expect(manager.sign(value)).toBe(referenceToken(secret, value));
      }
    }
  });

  test("verify() accepts a model-built token and returns the exact value", () => {
    for (const secret of [SECRET_A, SECRET_B]) {
      const manager = new SignedCookieManager(secret);
      for (const value of VALUES) {
        const token = referenceToken(secret, value);
        expect(referenceSplit(token)).toEqual({
          value,
          mac: referenceMac(secret, value),
        });
        expect(manager.verify(token)).toBe(value);
      }
    }
  });

  test("verify() rejects a token under every wrong-key and wrong-value combination", () => {
    const managerA = new SignedCookieManager(SECRET_A);
    const managerB = new SignedCookieManager(SECRET_B);
    for (const value of VALUES) {
      const tokenA = referenceToken(SECRET_A, value);
      // Same value, wrong key.
      expect(managerB.verify(tokenA)).toBeNull();
      // Same key, a different value's MAC spliced in.
      for (const other of VALUES) {
        if (other === value) continue;
        const spliced = `${value}.${referenceMac(SECRET_A, other)}`;
        expect(managerA.verify(spliced)).toBeNull();
      }
    }
  });

  test("sign() rejects ill-formed values that do not round-trip through UTF-8", () => {
    const manager = new SignedCookieManager(SECRET_A);
    for (const value of ILL_FORMED) {
      expect(referenceWellFormed(value)).toBe(false);
      expect(() => manager.sign(value)).toThrow(
        "Cookie value must be well-formed Unicode",
      );
    }
    // A well-formed pair and a literal U+FFFD remain accepted.
    for (const value of ["\uD83D\uDE00", "\uFFFD", "a\uD83D\uDE00b"]) {
      expect(referenceWellFormed(value)).toBe(true);
      expect(() => manager.sign(value)).not.toThrow();
    }
  });

  test("verify() rejects a token whose payload was swapped for an ill-formed lookalike", () => {
    const manager = new SignedCookieManager(SECRET_A);
    // U+FFFD and a lone surrogate encode to identical UTF-8 bytes, so the
    // original MAC still validates byte-wise; well-formedness must still gate.
    const issued = manager.sign("account-\uFFFD");
    const mac = referenceSplit(issued)!.mac;
    expect(
      Buffer.from("account-\uFFFD").equals(Buffer.from("account-\uD800")),
    ).toBe(true);

    for (const swapped of ["account-\uD800", "account-\uDC00", "\uD800"]) {
      const tampered = `${swapped}.${mac}`;
      expect(referenceWellFormed(swapped)).toBe(false);
      expect(manager.verify(tampered)).toBeNull();
    }
  });

  test("verify() rejects malformed token layouts without throwing", () => {
    const manager = new SignedCookieManager(SECRET_A);
    const malformed: unknown[] = [
      "no-dot-at-all",
      ".",
      "value.",
      ".mac",
      null,
      undefined,
      42,
      {},
      ["v"],
    ];
    for (const token of malformed) {
      expect(manager.verify(token as unknown as string)).toBeNull();
    }
  });

  test("constructor enforces the independent byte-length secret floor", () => {
    // 31 ASCII bytes is below the documented floor; 32 is exactly at it.
    expect(() => new SignedCookieManager("a".repeat(31))).toThrow(
      "Session secret must be at least 32 bytes",
    );
    expect(() => new SignedCookieManager("a".repeat(32))).not.toThrow();
    // Multibyte secrets are measured in bytes, not UTF-16 code units.
    expect(() => new SignedCookieManager("\u{1F600}".repeat(8))).not.toThrow(); // 32 bytes
    expect(() => new SignedCookieManager("\u{1F600}".repeat(7))).toThrow(); // 28 bytes
  });

  test("verify() never returns a different string than the one authenticated", () => {
    const manager = new SignedCookieManager(SECRET_A);
    // Even a valid token whose MAC happens to match after a byte-equivalent
    // payload swap must return null rather than the swapped string.
    for (const value of VALUES) {
      const token = referenceToken(SECRET_A, value);
      const returned = manager.verify(token);
      if (returned !== null) {
        expect(Buffer.from(returned).equals(Buffer.from(value))).toBe(true);
        expect(returned).toBe(value);
      }
    }
  });
});
