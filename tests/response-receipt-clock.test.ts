import { describe, expect, it, spyOn } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { ResponseSigner } from "../src/response-signer.js";

const secret = "r".repeat(64); // 合成本地HMAC夹具，不是钱包私钥或实际凭据。
const body = '{"ok":true}';
const invalidClocks: unknown[] = [
  NaN,
  Infinity,
  -Infinity,
  -1,
  0.25,
  Number.MAX_SAFE_INTEGER + 1,
  "1000",
  "not-a-clock",
  1000n,
  null,
  undefined,
];

function withClock(run: (set: (value: unknown) => void) => void): void {
  let observed: unknown = 1000;
  const clock = spyOn(Date, "now").mockImplementation(() => observed as number);
  try {
    run((value) => {
      observed = value;
    });
  } finally {
    clock.mockRestore();
  }
}
function signer(): ResponseSigner {
  return new ResponseSigner({ signingSecret: secret, keyId: "clock-test" });
}

describe("response receipt clock validation", () => {
  it("receipt_clock_refuses_to_mint_receipts_with_unusable_local_time", () =>
    withClock((set) => {
      const instance = signer();
      // 收集全部变体再断言，原版反例也必须实际执行每一种输入。
      const results = invalidClocks.map((value) => {
        set(value);
        try {
          instance.signReceipt("tx-clock", "req-clock", 200, body);
          return "issued";
        } catch (error) {
          return error instanceof Error ? error.message : "unknown error";
        }
      });
      expect(results).toEqual(invalidClocks.map(() => "Invalid receipt clock"));
    }));

  it("receipt_clock_does_not_authenticate_an_expired_receipt_without_a_valid_clock", () =>
    withClock((set) => {
      const instance = signer();
      const { receipt } = instance.signReceipt(
        "tx-clock",
        "req-clock",
        200,
        body,
      );
      set(1011);
      expect(instance.verifyReceipt(receipt, body, 10)).toBe(false);
      const results = invalidClocks.map((value) => {
        set(value);
        try {
          return instance.verifyReceipt(receipt, body, 10);
        } catch {
          return "threw";
        }
      });
      expect(results).toEqual(invalidClocks.map(() => false));
    }));

  it("receipt_clock_preserves_exact_age_boundary_and_future_rejection", () =>
    withClock((set) => {
      const instance = signer();
      const { receipt } = instance.signReceipt(
        "tx-clock",
        "req-clock",
        200,
        body,
      );
      set(1010);
      expect(instance.verifyReceipt(receipt, body, 10)).toBe(true);
      set(1011);
      expect(instance.verifyReceipt(receipt, body, 10)).toBe(false);
      set(999);
      expect(instance.verifyReceipt(receipt, body, 10)).toBe(false);
      set(1000);
      expect(instance.verifyReceipt(receipt, body, 0)).toBe(true);
    }));

  it("receipt_clock_keeps_safe_numeric_boundaries_and_the_existing_mac_format", () =>
    withClock((set) => {
      const instance = signer();
      for (const timestamp of [0, Number.MAX_SAFE_INTEGER]) {
        set(timestamp);
        const { receipt, headerValue } = instance.signReceipt(
          "tx-clock",
          "req-clock",
          200,
          body,
        );
        const hash = "0x" + createHash("sha256").update(body).digest("hex");
        const expected =
          "hmac_" +
          createHmac("sha256", secret)
            .update(
              JSON.stringify([
                "kite-receipt-v1",
                "clock-test",
                "tx-clock",
                "req-clock",
                200,
                hash,
                timestamp,
              ]),
            )
            .digest("hex");
        expect(receipt.timestampMs).toBe(timestamp);
        expect(receipt.signature).toBe(expected);
        expect(headerValue).toContain(`ts="${timestamp}"`);
        expect(instance.verifyReceipt(receipt, body, 0)).toBe(true);
      }
    }));

  it("receipt_clock_preserves_body_and_field_authentication_with_one_snapshot", () =>
    withClock(() => {
      const instance = signer();
      const { receipt } = instance.signReceipt(
        "tx-clock",
        "req-clock",
        200,
        body,
      );
      expect(instance.verifyReceipt(receipt, body)).toBe(true);
      expect(instance.verifyReceipt(receipt, body + " ")).toBe(false);
      expect(
        instance.verifyReceipt({ ...receipt, paymentTxHash: "tx-other" }, body),
      ).toBe(false);
      expect(
        instance.verifyReceipt({ ...receipt, requestId: "req-other" }, body),
      ).toBe(false);
      expect(
        instance.verifyReceipt({ ...receipt, statusCode: 201 }, body),
      ).toBe(false);
      expect(
        instance.verifyReceipt({ ...receipt, signature: "hmac_bad" }, body),
      ).toBe(false);
      let reads = 0;
      const changing = {
        ...receipt,
        get timestampMs() {
          return ++reads === 1 ? 1000 : NaN;
        },
      };
      expect(instance.verifyReceipt(changing, body)).toBe(true);
      expect(reads).toBe(1);
    }));

  it("receipt_clock_keeps_existing_invalid_receipt_and_age_policy_guards", () =>
    withClock(() => {
      const instance = signer();
      const { receipt } = instance.signReceipt(
        "tx-clock",
        "req-clock",
        200,
        body,
      );
      for (const age of [NaN, Infinity, -Infinity, -1])
        expect(instance.verifyReceipt(receipt, body, age)).toBe(false);
      for (const timestamp of invalidClocks) {
        expect(
          instance.verifyReceipt(
            { ...receipt, timestampMs: timestamp as number },
            body,
          ),
        ).toBe(false);
      }
      expect(
        instance.verifyReceipt({ ...receipt, statusCode: 600 }, body),
      ).toBe(false);
      expect(
        instance.verifyReceipt(
          { ...receipt, requestId: "bad identifier" },
          body,
        ),
      ).toBe(false);
    }));
});
