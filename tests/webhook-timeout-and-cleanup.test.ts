import { expect, test } from "bun:test";
import {
  WebhookDispatcher,
  type WebhookEventPayload,
} from "../src/webhook-dispatcher.js";

const event: WebhookEventPayload = {
  id: "fixture-webhook-evt",
  eventType: "payment.settled",
  timestamp: 1,
  data: { amount: "10" },
};

function mockFetch(
  handler: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>,
): typeof fetch {
  return Object.assign(handler, { preconnect: fetch.preconnect });
}

test("rejects invalid or overflowing webhook timeouts before invoking fetch", async () => {
  for (const timeoutMs of [
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    2_147_483_648,
  ]) {
    let calls = 0;
    const fetchFn = mockFetch(async () => {
      calls++;
      return new Response(null, { status: 200 });
    });
    const result = await WebhookDispatcher.dispatch(
      {
        url: "https://merchant.example/hook",
        secret: "synthetic-webhook-secret-for-tests",
        timeoutMs,
      },
      event,
      fetchFn,
    );
    expect(result.success).toBe(false);
    expect(result.status).toBeUndefined();
    expect(result.error).toMatch(/timeout/i);
    expect(calls).toBe(0);
  }
});

test("preserves delivered status when response body cleanup throws or returns non-Promise", async () => {
  const getterThrows = new Response("ok", { status: 200 });
  Object.defineProperty(getterThrows, "body", {
    get() {
      throw new Error("cleanup boom");
    },
  });
  const cancelThrows = {
    ok: true,
    status: 200,
    body: {
      cancel() {
        throw new Error("cleanup boom");
      },
    },
  } as unknown as Response;
  const nonPromiseCancel = {
    ok: true,
    status: 200,
    body: {
      cancel() {
        return undefined;
      },
    },
  } as unknown as Response;

  for (const hostile of [getterThrows, cancelThrows, nonPromiseCancel]) {
    const fetchFn = mockFetch(async () => hostile);
    const result = await WebhookDispatcher.dispatch(
      {
        url: "https://merchant.example/hook",
        secret: "synthetic-webhook-secret-for-tests",
        timeoutMs: 100,
      },
      event,
      fetchFn,
    );
    expect(result).toEqual({ success: true, status: 200 });
    expect(JSON.stringify(result)).not.toContain("cleanup boom");
  }
});
