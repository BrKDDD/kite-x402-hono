import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { SignedCookieManager } from "../src/index.js";

const SECRET = "kite-session-secret-of-at-least-32-bytes";
const manager = () => new SignedCookieManager(SECRET);

/** Encode a token the way an older writer would: raw HMAC over the JS string. */
function legacyToken(value: string): string {
  const mac = createHmac("sha256", SECRET).update(value).digest("base64url");
  return `${value}.${mac}`;
}

describe("SignedCookieManager exact string identity", () => {
  it("signing an ill-formed value is rejected with a fixed diagnostic", () => {
    for (const illFormed of [
      "account-\ud800", // lone high surrogate
      "account-\udc00", // lone low surrogate
      "\ud800tail",
      "a\ud800b\udc00c",
    ]) {
      expect(() => manager().sign(illFormed)).toThrow(
        "Cookie value must be well-formed Unicode",
      );
    }
  });

  it("verifying a token whose payload was replaced with an ill-formed value under the same MAC returns null", () => {
    const issued = manager().sign("account-\ufffd");
    const mac = issued.slice(issued.lastIndexOf(".") + 1);

    // The replacement character and a lone surrogate encode to identical UTF-8 bytes,
    // so the unchanged MAC still validates while the returned string differs.
    const tampered = `account-\ud800.${mac}`;
    expect(
      Buffer.from("account-\ufffd").equals(Buffer.from("account-\ud800")),
    ).toBe(true);
    expect(manager().verify(tampered)).toBeNull();
  });

  it("a legacy MAC over an ill-formed value is not accepted", () => {
    for (const illFormed of ["account-\ud800", "\udc00x"]) {
      expect(manager().verify(legacyToken(illFormed))).toBeNull();
    }
  });

  it("well-formed Unicode remains byte-exact and is not normalized", () => {
    const values = [
      "account-\ufffd", // literal replacement character is valid
      "emoji-\u{1F600}", // supplementary pair
      "caf\u00e9", // composed
      "cafe\u0301", // decomposed — must stay distinct
      "",
      "value.with.dots",
    ];
    for (const value of values) {
      const signed = manager().sign(value);
      expect(manager().verify(signed)).toBe(value);
    }
    expect(manager().sign("caf\u00e9")).not.toBe(manager().sign("cafe\u0301"));
  });

  it("ordinary tampering and wrong keys are still rejected", () => {
    const signed = manager().sign("session-1");
    expect(manager().verify(signed)).toBe("session-1");
    expect(
      manager().verify(
        `session-2.${signed.slice(signed.lastIndexOf(".") + 1)}`,
      ),
    ).toBeNull();
    expect(new SignedCookieManager("b".repeat(40)).verify(signed)).toBeNull();
    expect(manager().verify("not-a-token")).toBeNull();
    // Non-string inputs must be rejected without throwing.
    for (const bogus of [null, undefined, 42, {}, ["v"]]) {
      expect(manager().verify(bogus as unknown as string)).toBeNull();
    }
  });
});
