import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import {
  WebhookDispatcher,
  type WebhookEventPayload,
} from "../src/webhook-dispatcher.js";

const event: WebhookEventPayload = {
  id: "fixture-notification",
  eventType: "payment.settled",
  timestamp: 1,
  data: { observation: "synthetic notification only" },
};
const endpoint = {
  url: "https://notification.example/hook",
  secret: "synthetic-fixture-secret",
  timeoutMs: 5,
};
const pendingMarker = Symbol("still pending after observer budget");

/** 保留Bun fetch附加属性，正常异步替身不依赖类型断言。 */
function mockFetch(
  handler: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>,
): typeof fetch {
  return Object.assign(handler, { preconnect: fetch.preconnect });
}

/** 观察预算只使原缺陷有限结束，不替换被测通知的5毫秒期限。 */
async function observe<T>(task: Promise<T>): Promise<T | typeof pendingMarker> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<typeof pendingMarker>((resolve) => {
        timer = setTimeout(() => resolve(pendingMarker), 200);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("WebhookDispatcher response admission deadline", () => {
  it("returns a structured timeout when injected delivery never resolves and ignores abort", async () => {
    let calls = 0;
    let signal: AbortSignal | undefined;
    const fetcher = mockFetch((_url, init) => {
      calls++;
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    const result = await observe(
      WebhookDispatcher.dispatch(endpoint, event, fetcher),
    );
    expect(signal?.aborted).toBe(true);
    expect(calls).toBe(1);
    expect(result).not.toBe(pendingMarker);
    expect(result).toMatchObject({ success: false });
    expect((result as { error: string }).error.length).toBeGreaterThan(0);
  });

  it("keeps the timeout result and best-effort cancels each late response body", async () => {
    for (const cleanup of [
      "resolve",
      "reject",
      "throw",
      "nonpromise",
      "getter",
    ] as const) {
      let release!: (response: Response) => void;
      let cancellations = 0;
      const fetcher = mockFetch(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      );
      const task = WebhookDispatcher.dispatch(endpoint, event, fetcher);
      const result = await observe(task);
      const response =
        cleanup === "getter"
          ? {
              ok: true,
              status: 200,
              get body() {
                cancellations++;
                throw new Error("cleanup fixture");
              },
            }
          : {
              ok: true,
              status: 200,
              body: {
                cancel() {
                  cancellations++;
                  if (cleanup === "throw") throw new Error("cleanup fixture");
                  if (cleanup === "reject")
                    return Promise.reject(new Error("cleanup fixture"));
                  if (cleanup === "nonpromise") return undefined;
                  return Promise.resolve();
                },
              },
            };
      release(response as unknown as Response);
      await task;
      await tick();
      expect(result).not.toBe(pendingMarker);
      expect(result).toMatchObject({ success: false });
      expect(cancellations).toBe(1);
    }
  });

  it("observes a transport rejection after the caller already received timeout", async () => {
    let reject!: (error: Error) => void;
    const fetcher = mockFetch(
      () =>
        new Promise<Response>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const task = WebhookDispatcher.dispatch(endpoint, event, fetcher);
    const result = await observe(task);
    reject(new Error("late transport fixture"));
    await task;
    await tick();
    expect(result).not.toBe(pendingMarker);
    expect(result).toMatchObject({ success: false });
    expect((result as { error: string }).error).not.toContain(
      "late transport fixture",
    );
  });

  it("preserves direct Response and thenable adapters without assuming promise methods", async () => {
    for (const value of [
      new Response(null, { status: 204 }),
      {
        then(resolve: (value: Response) => void) {
          resolve(new Response(null, { status: 204 }));
        },
      },
    ]) {
      const result = await WebhookDispatcher.dispatch(
        endpoint,
        event,
        (() => value) as unknown as typeof fetch,
      );
      expect(result).toEqual({ success: true, status: 204 });
    }
  });

  it("preserves one HTTP delivery, body HMAC and redirect refusal for a rejected HTTP status", async () => {
    let calls = 0;
    const fetcher = mockFetch((_url, init) => {
      calls++;
      const body = init?.body as string;
      const headers = new Headers(init?.headers);
      expect(headers.get("X-Kite-Signature")).toBe(
        createHmac("sha256", endpoint.secret).update(body).digest("hex"),
      );
      expect(body).toBe(JSON.stringify(event));
      expect(init?.redirect).toBe("error");
      return Promise.resolve(new Response(null, { status: 503 }));
    });
    expect(await WebhookDispatcher.dispatch(endpoint, event, fetcher)).toEqual({
      success: false,
      status: 503,
    });
    expect(calls).toBe(1);
  });

  it("keeps synchronous and ordinary asynchronous delivery errors structured", async () => {
    for (const fetcher of [
      () => {
        throw new Error("ordinary fixture");
      },
      () => Promise.reject(new Error("ordinary fixture")),
    ]) {
      expect(
        await WebhookDispatcher.dispatch(endpoint, event, mockFetch(fetcher)),
      ).toEqual({ success: false, error: "ordinary fixture" });
    }
  });

  it("retains abort-aware adapter timeout behavior without retrying", async () => {
    let calls = 0;
    const fetcher = mockFetch((_url, init) => {
      calls++;
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true },
        ),
      );
    });
    expect(
      await observe(WebhookDispatcher.dispatch(endpoint, event, fetcher)),
    ).toMatchObject({ success: false });
    expect(calls).toBe(1);
  });
});
