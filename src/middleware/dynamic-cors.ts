import { isSerializedOrigin } from "./cors-preflight-guard.js";

/**
 * Match a serialized origin's hostname against a caller-supplied allowlist pattern.
 *
 * The origin must be a valid serialized origin (see {@link isSerializedOrigin})
 * and must use the `https://` scheme; plain HTTP, opaque origins, and malformed
 * values are rejected without throwing.
 *
 * Matching is anchored to the full hostname: the pattern must match starting at
 * index 0 and consume the entire hostname (no trailing characters). Stateful
 * flags (`g`, `y`) are stripped before execution so repeated calls are
 * deterministic and the caller's `RegExp` is never mutated.
 *
 * @param origin - Serialized origin header value, e.g. `https://api.example.com`.
 * @param pattern - Anchored hostname allowlist pattern, e.g. `/^([a-z0-9-]+\.)?example\.com$/`.
 * @returns `true` when the origin is HTTPS and its hostname fully matches `pattern`.
 */
export function matchSubdomainOrigin(origin: string, pattern: RegExp): boolean {
  if (!isSerializedOrigin(origin) || !origin.startsWith("https://"))
    return false;
  // Copy to avoid changing caller state and disable stateful matching flags.
  const stable = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ""));
  const hostname = new URL(origin).hostname;
  const match = stable.exec(hostname);
  return match !== null && match.index === 0 && match[0] === hostname;
}
