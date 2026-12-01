import { describe, expect, test } from "bun:test";
import { IdempotencyCache } from "../src/idempotency.js";
import { PaymentNonceReplayGuard } from "../src/nonce-guard.js";
import { harness, PAYER, signature } from "./helpers.js";

describe("createPaymentProtection settlement and boundary hardening", () => {
  test("missing and invalid payments are rejected cleanly while /healthz stays open", async () => {
    const unpaid = harness({ nonceGuard: new PaymentNonceReplayGuard() });
    const health = await unpaid.app.request("/healthz");
    expect(health.status).toBe(200);

    const challenge = await unpaid.app.request("/v1/echo");
    expect(challenge.status).toBe(402);
    expect(challenge.headers.has("payment-required")).toBe(true);
    expect(unpaid.events).toEqual([]);

    const invalid = harness({
      valid: false,
      nonceGuard: new PaymentNonceReplayGuard(),
    });
    const sig = await signature(invalid.app);
    const rejected = await invalid.app.request("/v1/echo", {
      headers: { "payment-signature": sig },
    });
    expect(rejected.status).toBe(402);
    expect(rejected.headers.has("payment-response")).toBe(false);
    expect(invalid.events).toEqual(["verify"]);
  });

  test("settled 304 responses are cached and replayed without tripping nonce replay protection", async () => {
    const cache = new IdempotencyCache();
    const nonceGuard = new PaymentNonceReplayGuard();
    const { app, events } = harness({
      idempotencyCache: cache,
      nonceGuard,
      upstream: async () =>
        new Response(null, {
          status: 304,
          headers: {
            etag: '"etag-v1"',
            "last-modified": "Wed, 21 Oct 2015 07:28:00 GMT",
          },
        }),
    });

    const sig = await signature(app);
    const headers = {
      "idempotency-key": "settled-304-retry",
      "payment-signature": sig,
      "if-none-match": '"etag-v1"',
    };

    const first = await app.request("/v1/echo", { headers });
    expect(first.status).toBe(304);
    expect(first.headers.has("payment-response")).toBe(true);
    expect(first.headers.get("etag")).toBe('"etag-v1"');
    expect(first.headers.get("last-modified")).toBe(
      "Wed, 21 Oct 2015 07:28:00 GMT",
    );
    expect(first.headers.get("cache-control")).toContain("no-store");
    expect(await first.text()).toBe("");
    expect(events).toEqual(["verify", "upstream", "settle"]);
    expect(cache.size()).toBe(1);
    expect(nonceGuard.size()).toBe(1);

    const retry = await app.request("/v1/echo", { headers });
    expect(retry.status).toBe(304);
    expect(retry.headers.get("idempotent-replayed")).toBe("true");
    expect(retry.headers.get("cache-control")).toBe("no-store");
    expect(retry.headers.get("etag")).toBe('"etag-v1"');
    expect(retry.headers.get("last-modified")).toBe(
      "Wed, 21 Oct 2015 07:28:00 GMT",
    );
    expect(retry.headers.get("payment-response")).toBe(
      first.headers.get("payment-response"),
    );
    expect(await retry.text()).toBe("");
    expect(events).toEqual(["verify", "upstream", "settle"]);

    // Changing the idempotency key with the consumed signature still hits nonce replay protection.
    const differentKey = await app.request("/v1/echo", {
      headers: {
        ...headers,
        "idempotency-key": "different-304-key",
      },
    });
    expect(differentKey.status).toBe(402);
    expect(differentKey.headers.get("idempotent-replayed")).toBeNull();
    expect(await differentKey.json()).toEqual({
      error: "payment_nonce_replay_detected",
      message: "Payment nonce already consumed or currently in-flight",
    });
    expect(events).toEqual(["verify", "upstream", "settle"]);
  });

  test("non-304 redirects and upstream 500 failures skip settlement and release both reservations", async () => {
    let mode: "redirect" | "error" | "ok" = "redirect";
    const cache = new IdempotencyCache();
    const nonceGuard = new PaymentNonceReplayGuard();
    const { app, events } = harness({
      idempotencyCache: cache,
      nonceGuard,
      upstream: async () => {
        if (mode === "redirect") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://evil.example/steal" },
          });
        }
        if (mode === "error") {
          return new Response("upstream failure", { status: 500 });
        }
        return Response.json({ recovered: true });
      },
    });

    const sig = await signature(app);
    const headers = {
      "idempotency-key": "recover-after-failure",
      "payment-signature": sig,
    };

    const redirected = await app.request("/v1/echo", { headers });
    expect(redirected.status).toBe(502);
    expect(await redirected.json()).toEqual({
      error: "upstream_redirect_refused",
    });
    expect(events).toEqual(["verify", "upstream"]);
    expect(cache.size()).toBe(0);
    expect(nonceGuard.size()).toBe(0);

    mode = "error";
    const errored = await app.request("/v1/echo", { headers });
    expect(errored.status).toBe(500);
    expect(events).toEqual(["verify", "upstream", "verify", "upstream"]);
    expect(cache.size()).toBe(0);
    expect(nonceGuard.size()).toBe(0);

    mode = "ok";
    const recovered = await app.request("/v1/echo", { headers });
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual({ recovered: true });
    expect(events).toEqual([
      "verify",
      "upstream",
      "verify",
      "upstream",
      "verify",
      "upstream",
      "settle",
    ]);
    expect(cache.size()).toBe(1);
    expect(nonceGuard.size()).toBe(1);
  });

  test("refused settlement on 304 is never cached as a replayable success", async () => {
    const cache = new IdempotencyCache();
    const nonceGuard = new PaymentNonceReplayGuard();
    const { app, events } = harness({
      idempotencyCache: cache,
      nonceGuard,
      settles: false,
      upstream: async () =>
        new Response(null, { status: 304, headers: { etag: '"v1"' } }),
    });

    const headers = {
      "idempotency-key": "refused-304",
      "payment-signature": await signature(app),
    };
    const first = await app.request("/v1/echo", { headers });
    expect(first.status).toBe(402);
    const receipt = first.headers.get("payment-response");
    if (receipt) {
      const parsed = JSON.parse(Buffer.from(receipt, "base64").toString()) as {
        success?: boolean;
      };
      expect(parsed.success).toBe(false);
    }
    expect(cache.size()).toBe(0);
    expect(nonceGuard.size()).toBe(1);

    const retry = await app.request("/v1/echo", { headers });
    expect(retry.status).toBe(402);
    expect(retry.headers.get("idempotent-replayed")).toBeNull();
    expect(events).toEqual(["verify", "upstream", "settle"]);
  });

  test("post-settlement cache write failures do not discard a paid response or leak in-flight entries", async () => {
    class FailingCompleteCache extends IdempotencyCache {
      public override complete(): void {
        throw new Error("storage unavailable");
      }
    }

    const cache = new FailingCompleteCache();
    const nonceGuard = new PaymentNonceReplayGuard();
    const { app, events } = harness({
      idempotencyCache: cache,
      nonceGuard,
    });

    const headers = {
      "idempotency-key": "cache-write-error",
      "payment-signature": await signature(app),
    };
    const res = await app.request("/v1/echo", { headers });
    expect(res.status).toBe(200);
    expect(res.headers.has("payment-response")).toBe(true);
    expect(await res.json()).toEqual({ result: "protected response" });
    expect(events).toEqual(["verify", "upstream", "settle"]);
    expect(cache.size()).toBe(0);
    expect(nonceGuard.size()).toBe(1);
  });

  test.each([
    {
      name: "non-string nonce",
      nonce: 12345 as unknown,
      verifyPayer: PAYER as unknown,
    },
    {
      name: "whitespace-only nonce",
      nonce: "   " as unknown,
      verifyPayer: PAYER as unknown,
    },
    {
      name: "whitespace-only facilitator payer",
      nonce: `0x${"22".repeat(32)}` as unknown,
      verifyPayer: "   " as unknown,
    },
  ])(
    "rejects $name safely without throwing or reserving blank keys",
    async ({ nonce, verifyPayer }) => {
      const nonceGuard = new PaymentNonceReplayGuard();
      const { app, events } = harness({
        nonceGuard,
        facilitator: {
          verify: async () => {
            events.push("verify");
            return {
              isValid: true,
              payer: verifyPayer as string,
            };
          },
        },
      });

      const validSig = await signature(app);
      const parsed = JSON.parse(Buffer.from(validSig, "base64").toString()) as {
        payload: { authorization: Record<string, unknown> };
      };
      parsed.payload.authorization.nonce = nonce;
      const craftedSig = Buffer.from(JSON.stringify(parsed)).toString("base64");

      const res = await app.request("/v1/echo", {
        headers: { "payment-signature": craftedSig },
      });
      const text = await res.text();
      expect(res.status).toBe(402);
      expect(text).not.toContain("TypeError");
      expect(text).not.toContain("trim");
      expect(events).toEqual(["verify"]);
      expect(nonceGuard.size()).toBe(0);
    },
  );
});
