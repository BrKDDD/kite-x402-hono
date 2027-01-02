/**
 * Normalizes a value for use as a string field.
 *
 * Non-string inputs are coerced to an empty string. For strings, NUL bytes
 * (`\0`) are removed and surrounding whitespace is trimmed.
 *
 * @param input - Arbitrary value to sanitize.
 * @returns The sanitized string, or an empty string for non-string input.
 */
export function sanitizeString(input: unknown): string {
  if (typeof input !== "string") return "";
  return input.replace(/\0/g, "").trim();
}

/**
 * Checks whether a string is a 20-byte EVM address in hex format.
 *
 * The address must start with `0x` followed by exactly 40 hexadecimal
 * characters. Checksum casing is not enforced.
 *
 * @param address - Candidate address string.
 * @returns `true` if the string matches the expected EVM address format.
 */
export function isValidEvmAddress(address: string): boolean {
  // RegExp.test converts its input to a string; only primitive strings are addresses.
  if (typeof address !== "string") return false;
  return /^0x[a-fA-F0-9]{40}$/.test(address);
}

/**
 * Validates a settlement request payload.
 *
 * The payload must be a JSON object with:
 * - `payer`: a valid 20-byte EVM hex address (sanitized before validation)
 * - `amount`: a finite, positive number
 *
 * @param payload - Parsed request body to validate.
 * @returns Validation result containing `valid` and any human-readable `errors`.
 */
export function validateSettlementPayload(payload: any): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { valid: false, errors: ["Request body must be a JSON object"] };
  }

  const payer = sanitizeString(payload.payer);
  if (!payer || !isValidEvmAddress(payer)) {
    errors.push("Payer must be a valid 20-byte EVM hex address");
  }

  // 同一次金额观察参与所有校验，避免访问器重读拼接出不同金额的验证结果。
  const amount = payload.amount;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    errors.push("Amount must be a positive number");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
