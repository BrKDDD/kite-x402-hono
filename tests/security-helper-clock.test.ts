import { test, expect } from "bun:test";
import { createHmac } from "node:crypto";
import { verifyHmacSignature } from "../src/utils/hmacSignatureVerifier.js";
import { TokenBlacklist } from "../src/middleware/token-blacklist.js";
import { SlidingWindowLimiter } from "../src/middleware/sliding-window-limiter.js";
const secret = "k".repeat(32),
  payload = '{"event":"local-fixture"}';
const sign = (message: string) =>
  createHmac("sha256", secret).update(message).digest("hex");
async function clock<T>(now: number, fn: () => Promise<T>) {
  const original = Date.now;
  Date.now = () => now;
  try {
    return await fn();
  } finally {
    Date.now = original;
  }
}
for (const [label, now, stamp, expectedValid] of [
  ["NaN", NaN, "1000", false],
  ["negative", -1, "0", true],
  ["fractional", 1000.5, "1000", true],
  [
    "large finite",
    Number.MAX_SAFE_INTEGER + 1,
    String(Number.MAX_SAFE_INTEGER),
    true,
  ],
] as const) {
  test(`timestamp mode retains the reviewed ${label} clock outcome`, async () => {
    const result = await clock(now, () =>
      verifyHmacSignature(
        payload,
        secret,
        sign(`${stamp}.${payload}`),
        stamp,
        10,
      ),
    );
    expect(result).toEqual(
      expectedValid
        ? { isValid: true }
        : { isValid: false, error: "Invalid or expired timestamp" },
    );
  });
}
test("timestamp mode retains inclusive past and future tolerance boundaries", async () => {
  for (const now of [990, 1000, 1010]) {
    expect(
      (
        await clock(now, () =>
          verifyHmacSignature(
            payload,
            secret,
            sign(`1000.${payload}`),
            "1000",
            10,
          ),
        )
      ).isValid,
    ).toBe(true);
  }
});
test("outside either timestamp boundary remains rejected", async () => {
  for (const now of [989, 1011, Infinity, -Infinity]) {
    expect(
      (
        await clock(now, () =>
          verifyHmacSignature(
            payload,
            secret,
            sign(`1000.${payload}`),
            "1000",
            10,
          ),
        )
      ).isValid,
    ).toBe(false);
  }
});
test("raw payload mode does not consult the clock", async () => {
  const original = Date.now;
  Date.now = () => {
    throw new Error("raw mode must not read clock");
  };
  try {
    expect(await verifyHmacSignature(payload, secret, sign(payload))).toEqual({
      isValid: true,
    });
  } finally {
    Date.now = original;
  }
});
test("valid timestamp with wrong MAC is still rejected", async () => {
  expect(
    (
      await clock(1000, () =>
        verifyHmacSignature(payload, secret, "0".repeat(64), "1000", 10),
      )
    ).isValid,
  ).toBe(false);
});
test("malformed timestamp remains invalid", async () => {
  expect(
    (
      await clock(1000, () =>
        verifyHmacSignature(payload, secret, sign(`1e3.${payload}`), "1e3", 10),
      )
    ).isValid,
  ).toBe(false);
});
test("fractional tolerance remains invalid", async () => {
  expect(
    (
      await clock(1000, () =>
        verifyHmacSignature(
          payload,
          secret,
          sign(`1000.${payload}`),
          "1000",
          0.5,
        ),
      )
    ).isValid,
  ).toBe(false);
});

const brokenClocks = [NaN, Infinity, -Infinity];
test("revocation admission rejects broken clocks before reclaiming security state", async () => {
  const outcomes = [];
  for (const now of brokenClocks) {
    const list = new TokenBlacklist(2);
    await clock(1000, async () => list.revoke("prior", 2000));
    const result = await clock(now, async () => {
      try {
        list.revoke("next", 2100);
        return "accepted";
      } catch (error) {
        return error instanceof Error ? error.message : "unknown";
      }
    });
    const retained = await clock(1001, async () => list.isRevoked("prior"));
    outcomes.push({ result, retained });
  }
  expect(outcomes).toEqual(
    brokenClocks.map(() => ({
      result: "Invalid blacklist clock",
      retained: true,
    })),
  );
});
test("revocation lookups with broken clocks cannot expire a live token", async () => {
  const outcomes = [];
  for (const now of brokenClocks) {
    const list = new TokenBlacklist(2);
    await clock(1000, async () => list.revoke("prior", 2000));
    const result = await clock(now, async () => {
      try {
        return list.isRevoked("prior");
      } catch (error) {
        return error instanceof Error ? error.message : "unknown";
      }
    });
    const retained = await clock(1001, async () => list.isRevoked("prior"));
    outcomes.push({ result, retained });
  }
  expect(outcomes).toEqual(
    brokenClocks.map(() => ({
      result: "Invalid blacklist clock",
      retained: true,
    })),
  );
});
for (const key of ["new", "prior"]) {
  test(`sliding windows reject invalid clocks before cleaning or appending ${key} key`, async () => {
    const outcomes = [];
    for (const now of brokenClocks) {
      const limiter = new SlidingWindowLimiter(1000, 1, 2);
      expect(
        (await clock(1000, async () => limiter.check("prior"))).allowed,
      ).toBe(true);
      const result = await clock(now, async () => {
        try {
          limiter.check(key);
          return "accepted";
        } catch (error) {
          return error instanceof Error ? error.message : "unknown";
        }
      });
      const protectedAfter = !(
        await clock(1001, async () => limiter.check("prior"))
      ).allowed;
      outcomes.push({ result, protectedAfter });
    }
    expect(outcomes).toEqual(
      brokenClocks.map(() => ({
        result: "Invalid sliding window clock",
        protectedAfter: true,
      })),
    );
  });
}
test("unknown revocation lookups retain the clock-free map miss", () => {
  const original = Date.now;
  Date.now = () => {
    throw new Error("map miss does not need time");
  };
  try {
    expect(new TokenBlacklist().isRevoked("absent")).toBe(false);
  } finally {
    Date.now = original;
  }
});
test("valid revocations retain extension, exact expiry and ten-year bounds", async () => {
  const list = new TokenBlacklist(2);
  await clock(1000, async () => {
    list.revoke("token", 1010);
    list.revoke("token", 1005);
    list.revoke("past", 1000);
    expect(list.isRevoked("past")).toBe(false);
  });
  expect(await clock(1009, async () => list.isRevoked("token"))).toBe(true);
  expect(await clock(1010, async () => list.isRevoked("token"))).toBe(false);
  await clock(0, async () => {
    list.revoke("max", 10 * 365 * 24 * 60 * 60 * 1000);
    expect(() =>
      list.revoke("beyond", 10 * 365 * 24 * 60 * 60 * 1000 + 1),
    ).toThrow("Invalid revocation");
  });
});
test("valid windows retain exact cutoff and fail-closed key capacity", async () => {
  const limiter = new SlidingWindowLimiter(10, 2, 1);
  expect((await clock(1000, async () => limiter.check("a"))).allowed).toBe(
    true,
  );
  expect((await clock(1009, async () => limiter.check("a"))).allowed).toBe(
    true,
  );
  expect((await clock(1009, async () => limiter.check("a"))).allowed).toBe(
    false,
  );
  expect((await clock(1009, async () => limiter.check("b"))).allowed).toBe(
    false,
  );
  expect((await clock(1010, async () => limiter.check("a"))).allowed).toBe(
    true,
  );
});

test("finite negative and fractional readings keep retention compatibility", async () => {
  // 这里只拒绝非有限时间；不借故收紧原有有限时间域或把回拨当成NaN。
  for (const now of [-1, 0.5]) {
    const list = new TokenBlacklist();
    await clock(now, async () => {
      list.revoke("finite", 1000);
      expect(list.isRevoked("finite")).toBe(true);
    });
    const limiter = new SlidingWindowLimiter(10, 1);
    await clock(now, async () => {
      expect(limiter.check("finite").allowed).toBe(true);
      expect(limiter.check("finite").allowed).toBe(false);
    });
  }
});
