import { createHmac, timingSafeEqual } from "node:crypto";
export interface HmacVerificationResult {
  isValid: boolean;
  error?: string;
}

/** Raw payload mode matches WebhookDispatcher. Timestamp mode signs `${timestamp}.${payload}`
 * with a Unix-millisecond timestamp; a timestamp must never be unsigned replay protection.
 * Callers must also deduplicate event IDs to prevent replay inside the tolerance window.
 */
/**
 * True when `value` round-trips through UTF-8 unchanged. Node encodes an
 * unpaired UTF-16 surrogate as U+FFFD, so distinct JS strings can share one
 * HMAC input unless they are rejected before signing or comparison.
 */
function isWellFormed(value: string): boolean {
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

export async function verifyHmacSignature(
  payload: string,
  secret: string,
  signatureHex: string,
  timestampHeader?: string,
  maxToleranceMs = 300000,
): Promise<HmacVerificationResult> {
  if (
    typeof payload !== "string" ||
    !isWellFormed(payload) ||
    typeof secret !== "string" ||
    !isWellFormed(secret) ||
    Buffer.byteLength(secret) < 32 ||
    typeof signatureHex !== "string" ||
    !/^[a-fA-F0-9]{64}$/.test(signatureHex) ||
    !Number.isSafeInteger(maxToleranceMs) ||
    maxToleranceMs < 0
  )
    return { isValid: false, error: "Invalid signature parameters" };
  let message = payload;
  if (timestampHeader !== undefined) {
    if (typeof timestampHeader !== "string")
      return { isValid: false, error: "Invalid or expired timestamp" };
    const timestamp = Number(timestampHeader);
    if (!/^\d+$/.test(timestampHeader) || !Number.isSafeInteger(timestamp))
      return { isValid: false, error: "Invalid or expired timestamp" };
    const now = Date.now();
    // NaN不能让时效比较失效后继续认证；原有有限时间容忍策略保持不变。
    if (!Number.isFinite(now) || Math.abs(now - timestamp) > maxToleranceMs)
      return { isValid: false, error: "Invalid or expired timestamp" };
    message = `${timestampHeader}.${payload}`;
  }
  const expected = createHmac("sha256", secret).update(message).digest();
  return {
    isValid: timingSafeEqual(expected, Buffer.from(signatureHex, "hex")),
  };
}
export default verifyHmacSignature;
