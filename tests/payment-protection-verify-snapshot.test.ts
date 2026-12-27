import { describe, expect, test } from "bun:test";
import type { FacilitatorClient } from "@x402/core/server";
import { createPaymentProtection } from "../src/payment-protection.js";
import { PaymentNonceReplayGuard } from "../src/nonce-guard.js";
import { harness, PAYER, signature, testConfig } from "./helpers.js";

const NONCE_A = `0x${"11".repeat(32)}`;
const NONCE_B = `0x${"22".repeat(32)}`;

describe("createPaymentProtection verification field snapshots", () => {
  test("class-backed verification reserves only the verified payer's nonce", async () => {
    const verifiedPayer = `0x${"ab".repeat(20)}`;
    const nonce = `0x${"00".repeat(32)}`;
    const nonceGuard = new PaymentNonceReplayGuard();
    let validityReads = 0;
    let payerReads = 0;
    class Verification {
      get isValid() {
        return ++validityReads === 1;
      }
      get payer() {
        return ++payerReads === 1 ? verifiedPayer : PAYER;
      }
    }
    const { app, events } = harness({
      nonceGuard,
      facilitator: {
        verify: async () => {
          events.push("verify");
          return new Verification();
        },
      },
    });
    const response = await app.request("/v1/echo", {
      headers: { "payment-signature": await signature(app) },
    });
    expect(response.status).toBe(200);
    expect(events).toEqual(["verify", "upstream", "settle"]);
    expect(nonceGuard.check(verifiedPayer, nonce)).toBe("CONSUMED");
    expect(nonceGuard.check(PAYER, nonce)).toBe("AVAILABLE");
    expect([validityReads, payerReads]).toEqual([1, 1]);
  });

  test("non-enumerable rejection details and extensions survive verification", async () => {
    const observed = Object.defineProperties(
      { isValid: false },
      {
        invalidReason: { value: "invalid_payment" },
        invalidMessage: { value: "Payment declined" },
        extensions: { value: { example: {} } },
      },
    );
    const { facilitator } = createPaymentProtection(
      {
        verify: async () => observed,
        settle: async () => {
          throw new Error("unexpected settlement");
        },
        getSupported: async () => ({ kinds: [], extensions: [], signers: {} }),
      },
      testConfig(),
      {},
    );
    expect(await facilitator.verify({} as never, {} as never)).toEqual({
      isValid: false,
      invalidReason: "invalid_payment",
      invalidMessage: "Payment declined",
      extensions: { example: {} },
    });
  });

  test("facilitator payer getter is read once and cannot reject a valid payment", async () => {
    let reads = 0;
    const nonceGuard = new PaymentNonceReplayGuard();
    const { app, events } = harness({
      nonceGuard,
      facilitator: {
        verify: async () => {
          events.push("verify");
          return {
            isValid: true,
            get payer() {
              reads++;
              return reads === 1 ? PAYER : undefined;
            },
          } as { isValid: boolean; payer?: string };
        },
      },
    });

    const res = await app.request("/v1/echo", {
      headers: { "payment-signature": await signature(app) },
    });

    expect(res.status).toBe(200);
    expect(reads).toBe(1);
    expect(events).toEqual(["verify", "upstream", "settle"]);
    expect(nonceGuard.size()).toBe(1);
  });

  test("authorization payload getters are read once before reserving the nonce", async () => {
    const nonceGuard = new PaymentNonceReplayGuard();
    let payloadReads = 0;
    let authorizationReads = 0;
    const base: FacilitatorClient = {
      getSupported: async () => ({ kinds: [], extensions: [], signers: {} }),
      verify: async () => ({ isValid: true }),
      settle: async () => ({
        success: true,
        transaction: "0xfixture",
        network: testConfig().chain.network,
        payer: PAYER,
      }),
    };
    const protection = createPaymentProtection(base, testConfig(), {
      nonceGuard,
    });
    const payload = {
      get payload() {
        payloadReads++;
        return {
          get authorization() {
            authorizationReads++;
            return {
              from: PAYER,
              nonce: authorizationReads === 1 ? NONCE_A : NONCE_B,
            };
          },
        };
      },
    };
    const context = {
      req: { header: () => undefined },
    } as unknown as Parameters<typeof protection.run>[0];

    const result = await protection.run(context, async () => {
      const verified = await protection.facilitator.verify(
        payload as never,
        {} as never,
      );
      expect(verified.isValid).toBe(true);
      const settled = await protection.facilitator.settle(
        payload as never,
        {} as never,
      );
      expect(settled.success).toBe(true);
      return new Response("ok");
    });

    expect(result).toBeInstanceOf(Response);
    expect(payloadReads).toBe(1);
    expect(authorizationReads).toBe(1);
    expect(nonceGuard.check(PAYER, NONCE_A)).toBe("CONSUMED");
    expect(nonceGuard.check(PAYER, NONCE_B)).toBe("AVAILABLE");
  });

  for (const [firstRead, secondRead] of [
    [false, true],
    [true, false],
  ] as const) {
    test(`facilitator isValid getter returning ${firstRead} then ${secondRead} is observed once`, async () => {
      let isValidReads = 0;
      const nonceGuard = new PaymentNonceReplayGuard();
      const { app, events } = harness({
        nonceGuard,
        facilitator: {
          verify: async () => {
            events.push("verify");
            return {
              get isValid() {
                isValidReads++;
                return isValidReads === 1 ? firstRead : secondRead;
              },
              payer: PAYER,
            } as { isValid: boolean; payer?: string };
          },
        },
      });

      const res = await app.request("/v1/echo", {
        headers: { "payment-signature": await signature(app) },
      });

      // The wrapper and the SDK middleware must classify the same observation:
      // the first read decides admission, nonce reservation and settlement.
      if (firstRead) {
        expect(res.status).toBe(200);
        expect(events).toEqual(["verify", "upstream", "settle"]);
        expect(nonceGuard.check(PAYER, `0x${"00".repeat(32)}`)).toBe(
          "CONSUMED",
        );
      } else {
        expect(res.status).toBe(402);
        expect(events).toEqual(["verify"]);
        expect(nonceGuard.size()).toBe(0);
      }
      expect(isValidReads).toBe(1);
    });
  }
});
