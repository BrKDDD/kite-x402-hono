import { expect, test } from "bun:test";
import { PaymentNonceReplayGuard } from "../src/nonce-guard.js";

const unsafeTimes = [
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  Number.MAX_SAFE_INTEGER,
  -(Number.MAX_SAFE_INTEGER + 1),
  1e20,
  -1e20,
];

test("unsafe finite clocks are rejected before a consumed deadline can collapse", () => {
  for (const now of unsafeTimes) {
    const guard = new PaymentNonceReplayGuard({ consumedTtlMs: 10 });
    expect(() => guard.commit("payer", "nonce", now)).toThrow(
      "finite and safe",
    );
    expect(guard.check("payer", "nonce", 1)).toBe("AVAILABLE");
  }
});

test("unsafe observations cannot poison later consumed retention", () => {
  for (const now of unsafeTimes) {
    const guard = new PaymentNonceReplayGuard({ consumedTtlMs: 10 });
    expect(() => guard.check("observer", "other", now)).toThrow(
      "finite and safe",
    );
    expect(() => guard.size(now)).toThrow("finite and safe");
    expect(() => guard.acquire("payer", "other", now)).toThrow(
      "finite and safe",
    );

    guard.commit("payer", "nonce", 1);
    expect(guard.check("payer", "nonce", 10)).toBe("CONSUMED");
    expect(guard.check("payer", "nonce", 11)).toBe("AVAILABLE");
  }
});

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
      expect(invoke).toThrow("finite and safe");
      expect(guard.check("payer", "nonce", 0)).toBe("IN_FLIGHT");
      owner.commit(5);
      expect(guard.check("payer", "nonce", 6)).toBe("CONSUMED");
    }
  }
});

test("owner commit rejects unsafe finite times before replacing an active lease", () => {
  for (const now of unsafeTimes) {
    const guard = new PaymentNonceReplayGuard({ consumedTtlMs: 10 });
    const owner = guard.reserve("payer", "nonce", 0)!;
    expect(() => owner.commit(now)).toThrow("finite and safe");
    expect(guard.check("payer", "nonce", 0)).toBe("IN_FLIGHT");
    owner.commit(5);
    expect(guard.check("payer", "nonce", 6)).toBe("CONSUMED");
  }
});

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
