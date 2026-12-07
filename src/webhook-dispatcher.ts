/**
 * Payment Lifecycle Webhook Dispatcher
 * Dispatches HMAC-SHA256 signed event notifications to merchant webhooks upon payment settlement.
 */

import { createHmac } from "crypto";

export interface WebhookEventPayload {
  id: string;
  eventType: "payment.verified" | "payment.settled" | "payment.failed";
  timestamp: number;
  data: Record<string, any>;
}

export interface WebhookEndpointConfig {
  url: string;
  secret: string;
  timeoutMs?: number;
}

function cancelResponseBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => {});
  } catch {
    /* 通知结果不受清理适配器异常影响。 */
  }
}

/** 只限制等待通知响应，不承诺撤销已发出的通知或付款。 */
function waitForResponse(
  send: () => Promise<Response>,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    let finished = false;
    let abortFallback: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      if (abortFallback !== undefined) clearTimeout(abortFallback);
    };
    const fail = (reason: unknown) => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(reason);
    };
    const onAbort = () => {
      // 让遵守abort的适配器先保留原错误；忽略信号时下一轮也必须结束等待。
      abortFallback = setTimeout(() => fail(signal.reason), 0);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      fail(signal.reason);
      return;
    }
    let delivery: Promise<Response>;
    try {
      delivery = send();
    } catch (error) {
      fail(error);
      return;
    }
    // Promise.resolve兼容原先await支持的直接Response和thenable适配器。
    Promise.resolve(delivery).then((response) => {
      if (finished || signal.aborted) {
        cancelResponseBody(response);
        if (!finished) fail(signal.reason);
        return;
      }
      finished = true;
      cleanup();
      resolve(response);
    }, fail);
  });
}

export class WebhookDispatcher {
  public static signPayload(payload: string, secret: string): string {
    return createHmac("sha256", secret).update(payload).digest("hex");
  }

  public static async dispatch(
    endpoint: WebhookEndpointConfig,
    event: WebhookEventPayload,
    fetchFn = fetch,
  ): Promise<{ success: boolean; status?: number; error?: string }> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // 通知准备失败也走结构化结果；通知失败不能作为重试链上付款的依据。
      const timeoutMs = endpoint.timeoutMs ?? 5000;
      if (
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 1 ||
        timeoutMs > 2_147_483_647
      ) {
        throw new Error("Invalid webhook timeout");
      }
      const serialized = JSON.stringify(event);
      // 路由和去重元数据必须来自签名覆盖的正文，不能再次读取可变调用方对象。
      const envelope: unknown = JSON.parse(serialized);
      if (!envelope || typeof envelope !== "object" || Array.isArray(envelope))
        throw new Error("Invalid webhook event envelope");
      const { id, eventType } = envelope as Record<string, unknown>;
      if (
        typeof id !== "string" ||
        !id ||
        typeof eventType !== "string" ||
        !["payment.verified", "payment.settled", "payment.failed"].includes(
          eventType,
        )
      )
        throw new Error("Invalid webhook event envelope");
      let headerId: string | null = null;
      try {
        headerId = new Headers({ "X-Kite-Event-Id": id }).get(
          "X-Kite-Event-Id",
        );
      } catch {
        // 无法表示为HTTP头的值统一在发送前拒绝，不暴露原始元数据。
      }
      if (headerId !== id) throw new Error("Invalid webhook event envelope");
      const signature = this.signPayload(serialized, endpoint.secret);
      timeout = setTimeout(() => controller.abort(), timeoutMs);
      // 等待时限与签名正文元数据分别保留：中止不证明接收方未处理通知。
      const resp = await waitForResponse(
        () =>
          fetchFn(endpoint.url, {
            method: "POST",
            redirect: "error",
            headers: {
              "Content-Type": "application/json",
              "X-Kite-Signature": signature,
              "X-Kite-Event-Id": id,
              "X-Kite-Event-Type": eventType,
            },
            body: serialized,
            signal: controller.signal,
          }),
        controller.signal,
      );

      cancelResponseBody(resp);
      return {
        success: resp.ok,
        status: resp.status,
      };
    } catch (err) {
      return {
        success: false,
        error:
          err instanceof Error && typeof err.message === "string" && err.message
            ? err.message
            : "Failed to dispatch webhook",
      };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
}
