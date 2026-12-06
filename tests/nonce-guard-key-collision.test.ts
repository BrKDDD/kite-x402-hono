import { expect, test } from "bun:test";
import { PaymentNonceReplayGuard } from "../src/nonce-guard.js";

test("distinct (payer, nonce) tuples containing colons do not collide", () => {
  const guard = new PaymentNonceReplayGuard();

  expect(guard.acquire("eip155:2368", "0x1", 1000)).toBe(true);
  expect(guard.check("eip155", "2368:0x1", 1000)).toBe("AVAILABLE");
  expect(guard.acquire("eip155", "2368:0x1", 1000)).toBe(true);

  // Releasing one tuple must never revoke the other active lease.
  guard.release("eip155", "2368:0x1");
  expect(guard.check("eip155:2368", "0x1", 1000)).toBe("IN_FLIGHT");
  expect(guard.check("eip155", "2368:0x1", 1000)).toBe("AVAILABLE");
});

test("still normalizes whitespace and casing for identical (payer, nonce) pairs", () => {
  const guard = new PaymentNonceReplayGuard();
  expect(guard.acquire("  0xAbCd  ", " 0x01 ", 1000)).toBe(true);
  expect(guard.check("0xabcd", "0X01", 1000)).toBe("IN_FLIGHT");
  expect(guard.acquire("0xABCD", "0x01", 1000)).toBe(false);
});
