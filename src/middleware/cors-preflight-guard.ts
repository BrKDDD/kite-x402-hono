/** Accept only serialized HTTP(S) origins, never URL paths or credentials. */
export function isSerializedOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return ["http:", "https:"].includes(url.protocol) && url.origin === origin;
  } catch {
    return false;
  }
}

export function isValidCorsOrigin(
  origin: string | undefined,
  allowedOrigins: string[],
  credentials = false,
): boolean {
  if (!origin || !isSerializedOrigin(origin)) return false;
  // A malformed policy (string, array-like or object) must fail closed rather
  // than using String#includes substring matching or throw a raw TypeError.
  if (!Array.isArray(allowedOrigins)) return false;
  if (allowedOrigins.includes(origin)) return true;
  return !credentials && allowedOrigins.includes("*");
}
