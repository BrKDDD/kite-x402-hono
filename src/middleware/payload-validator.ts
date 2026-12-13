import { tryParseAtomicAmount } from "../amount.js";

export function sanitizeString(input: unknown): string {
  if (typeof input !== "string") return "";
  return input.replace(/\0/g, "").trim();
}

export function isValidEvmAddress(address: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(address);
}

/**
 * Atomic amounts are integer counts of the token's smallest unit, so this
 * validator reuses the package-wide rule from `amount.ts` instead of accepting
 * any positive `number`. A fractional number or an integer past
 * `Number.MAX_SAFE_INTEGER` passes a finiteness check but cannot be
 * represented as a uint256 amount, and the settlement pipeline discards it
 * (`tryParseAtomicAmount` returns `null`) after the payload was accepted here.
 * The same rule also admits the bigint and decimal-integer-string amounts that
 * `ReceiptMemoryCache`, `ReceiptStore` and `SettlementReconciler` already take.
 */
function isPositiveAtomicAmount(amount: unknown): boolean {
  const parsed = tryParseAtomicAmount(amount);
  return parsed !== null && parsed > 0n;
}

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

  if (!isPositiveAtomicAmount(payload.amount)) {
    errors.push(
      "Amount must be a positive atomic amount: a bigint, a decimal integer string, or a safe integer below 2^256",
    );
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
