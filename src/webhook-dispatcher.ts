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

function dispatchErrorMessage(error: unknown): string {
  try {
    const message = error instanceof Error ? error.message : undefined;
    if (typeof message === "string" && message) return message;
  } catch {
    // A proxy can throw during instanceof, and a lazy message can throw on read.
  }
  return "Failed to dispatch webhook";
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
      const resp = await fetchFn(endpoint.url, {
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
      });

      try {
        void resp.body?.cancel().catch(() => {});
      } catch {
        /* best effort */
      }
      return {
        success: resp.ok,
        status: resp.status,
      };
    } catch (err) {
      return { success: false, error: dispatchErrorMessage(err) };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
}
