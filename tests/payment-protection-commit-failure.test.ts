import { expect, test } from "bun:test";
import { PaymentNonceReplayGuard } from "../src/nonce-guard.js";
import { harness, PAYER, signature } from "./helpers.js";

const NONCE = `0x${"00".repeat(32)}`;

/**
 * Wrap the real guard's owner-bound lease and fail its first commit through
 * the real commit path with a non-finite local clock observation.
 */
class CommitFailingGuard extends PaymentNonceReplayGuard {
  public failNextCommit = true;

  public override reserve(payer: string, nonce: string, now?: number) {
    const lease = super.reserve(payer, nonce, now);
    if (!lease) return null;
    return {
      commit: (at?: number) => {
        if (this.failNextCommit) {
          this.failNextCommit = false;
          return lease.commit(Number.NaN);
        }
        return lease.commit(at);
      },
      release: () => lease.release(),
    };
  }
}

test("a failed settlement commit releases the in-flight nonce reservation", async () => {
  const guard = new CommitFailingGuard();
  const { app, events } = harness({ nonceGuard: guard });
  const headers = { "payment-signature": await signature(app) };

  const first = await app.request("/v1/echo", { headers });
  expect(first.status).toBe(402);
  expect(events).toEqual(["verify", "upstream"]);
  expect(guard.size()).toBe(0);
  expect(guard.check(PAYER, NONCE)).toBe("AVAILABLE");

  const retry = await app.request("/v1/echo", { headers });
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual({ result: "protected response" });
  expect(events).toEqual([
    "verify",
    "upstream",
    "verify",
    "upstream",
    "settle",
  ]);
  expect(guard.size()).toBe(1);
  expect(guard.check(PAYER, NONCE)).toBe("CONSUMED");
});
