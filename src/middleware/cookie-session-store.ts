import crypto from "crypto";

/**
 * True when `value` round-trips through UTF-8 unchanged. An unpaired UTF-16
 * surrogate is replaced by U+FFFD on encode, so two different JS strings can
 * share one HMAC while verify() returns whichever one the caller supplied.
 */
function isWellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)!;
    if (code >= 0xd800 && code <= 0xdbff) {
      // charCodeAt past the end returns NaN, not undefined, so test the length.
      if (i + 1 >= value.length) return false;
      const next = value.charCodeAt(i + 1)!;
      if (next < 0xdc00 || next > 0xdfff) return false;
      i++; // consumed the low surrogate of a valid pair
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false; // low surrogate without a preceding high surrogate
    }
  }
  return true;
}

export class SignedCookieManager {
  private secret: string;

  constructor(secret: string) {
    // HMAC keys are derived from UTF-8 bytes; reject ill-formed UTF-16 before
    // distinct secrets can collapse to the same key (and non-string values).
    if (typeof secret !== "string" || !isWellFormed(secret))
      throw new Error("Session secret must be well-formed Unicode");
    if (Buffer.byteLength(secret) < 32)
      throw new Error("Session secret must be at least 32 bytes");
    this.secret = secret;
  }

  public sign(value: string): string {
    // Reject values whose UTF-16 identity is not preserved by UTF-8 encoding;
    // otherwise the MAC would authenticate a different string than verify returns.
    if (typeof value !== "string" || !isWellFormed(value))
      throw new Error("Cookie value must be well-formed Unicode");
    const signature = crypto
      .createHmac("sha256", this.secret)
      .update(value)
      .digest("base64url");
    return `${value}.${signature}`;
  }

  public verify(signedValue: string): string | null {
    if (typeof signedValue !== "string") return null;
    const lastDot = signedValue.lastIndexOf(".");
    if (lastDot === -1) return null;

    const value = signedValue.slice(0, lastDot);
    // An ill-formed payload can never be a value this manager issued; reject it
    // before the byte comparison so the returned string is always the signed one.
    if (!isWellFormed(value)) return null;
    const expected = this.sign(value);
    if (
      Buffer.byteLength(signedValue) === Buffer.byteLength(expected) &&
      crypto.timingSafeEqual(Buffer.from(signedValue), Buffer.from(expected))
    ) {
      return value;
    }
    return null;
  }
}
