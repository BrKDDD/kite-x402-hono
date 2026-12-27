/**
 * Regression tests for `PaymentNonceReplayGuard` clock handling.
 *
 * Every public clock argument (`now`) must be a finite, safe integer. Unsafe
 * values such as `Number.MAX_VALUE`, `1e20`, or values beyond
 * `Number.MAX_SAFE_INTEGER` can make deadline arithmetic collapse or lose
 * precision, so the guard rejects them before mutating any state. These tests
 * pin that contract across all public entry points and verify that rejected
 * calls never poison later retention or lease ownership.
 */
import { expect, test } from "bun:test";
import { PaymentNonceReplayGuard } from "../src/nonce-guard.js";

/** Finite values that are not safe integers and must be rejected as clocks. */
const unsafeTimes = [
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  Number.MAX_SAFE_INTEGER,
  -(Number.MAX_SAFE_INTEGER + 1),
  1e20,
  -1e20,
];

/** Asserts that a guard operation rejects the given clock as unsafe. */
function expectClockRejected(invoke: () => unknown): void {
  expect(invoke).toThrow("finite and safe");
}

/** `commit` must reject unsafe clocks without recording a consumed deadline. */
test("unsafe finite clocks are rejected before a consumed deadline can collapse", () => {
  for (const now of unsafeTimes) {
    const guard = new PaymentNonceReplayGuard({ consumedTtlMs: 10 });
    expectClockRejected(() => guard.commit("payer", "nonce", now));
    expect(guard.check("payer", "nonce", 1)).toBe("AVAILABLE");
  }
});

/** Read-only and acquire paths must reject unsafe clocks without side effects. */
test("unsafe observations cannot poison later consumed retention", () => {
  for (const now of unsafeTimes) {
    const guard = new PaymentNonceReplayGuard({ consumedTtlMs: 10 });
    expectClockRejected(() => guard.check("observer", "other", now));
    expectClockRejected(() => guard.size(now));
    expectClockRejected(() => guard.acquire("payer", "other", now));

    guard.commit("payer", "nonce", 1);
    expect(guard.check("payer", "nonce", 10)).toBe("CONSUMED");
    expect(guard.check("payer", "nonce", 11)).toBe("AVAILABLE");
  }
});

/** Every public entry point validates `now` before touching ownership state. */
test("all public clock paths reject unsafe finite times without changing ownership", () => {
  for (const operation of [
    "acquire",
    "reserve",
    "commit",
    "check",
    "size",
  ] as const) {
    for (const now of unsafeTimes) {
      const guard = new PaymentNonceReplayGuard({ consumedTtlMs: 10 });
      const owner = guard.reserve("payer", "nonce", 0)!;
      const invoke = () =>
        operation === "size"
          ? guard.size(now)
          : guard[operation]("payer", "nonce", now);
      expectClockRejected(invoke);
      expect(guard.check("payer", "nonce", 0)).toBe("IN_FLIGHT");
      owner.commit(5);
      expect(guard.check("payer", "nonce", 6)).toBe("CONSUMED");
    }
  }
});

/** A lease owner's `commit` rejects unsafe clocks and keeps the lease active. */
test("owner commit rejects unsafe finite times before replacing an active lease", () => {
  for (const now of unsafeTimes) {
    const guard = new PaymentNonceReplayGuard({ consumedTtlMs: 10 });
    const owner = guard.reserve("payer", "nonce", 0)!;
    expectClockRejected(() => owner.commit(now));
    expect(guard.check("payer", "nonce", 0)).toBe("IN_FLIGHT");
    owner.commit(5);
    expect(guard.check("payer", "nonce", 6)).toBe("CONSUMED");
  }
});

/** Valid safe clocks, including fractional and near-boundary values, expire exactly. */
test("safe finite clocks, including fractions near the upper bound, keep exact deadlines", () => {
  const guard = new PaymentNonceReplayGuard({ consumedTtlMs: 10 });
  guard.commit("fraction", "nonce", -1.5);
  expect(guard.check("fraction", "nonce", 8.49)).toBe("CONSUMED");
  expect(guard.check("fraction", "nonce", 8.5)).toBe("AVAILABLE");

  const upper = Number.MAX_SAFE_INTEGER - 100;
  guard.commit("upper", "nonce", upper);
  expect(guard.check("upper", "nonce", upper)).toBe("CONSUMED");
  expect(guard.check("upper", "nonce", upper + 9)).toBe("CONSUMED");
  expect(guard.check("upper", "nonce", upper + 10)).toBe("AVAILABLE");
});
