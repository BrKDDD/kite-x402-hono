import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { Context } from "hono";
import type { FacilitatorClient } from "@x402/core/server";
import type { Config } from "./config.js";
import type { AppOptions } from "./app.js";
import { IdempotencyCache } from "./idempotency.js";
import { BodyTooLarge, cleanHeaders, readLimited } from "./proxy.js";

interface Lease {
  payer: string;
  nonce: string;
  settling: boolean;
  reservation: { commit: () => void; release: () => void };
}
interface Scope {
  lease?: Lease;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;

const readAuthorization = (
  value: unknown,
): Record<string, unknown> | undefined => {
  if (!isRecord(value)) return undefined;
  const payload = value.payload;
  if (!isRecord(payload)) return undefined;
  const authorization = payload.authorization;
  return isRecord(authorization) ? authorization : undefined;
};

const isNullBodyResponse = (method: string, status: number): boolean =>
  method === "HEAD" || [204, 205, 304].includes(status);

export function createPaymentProtection(
  base: FacilitatorClient,
  config: Config,
  options: AppOptions,
  onRequestTooLarge?: () => void,
) {
  const storage = new AsyncLocalStorage<Scope>();
  const cache = options.idempotencyCache ?? new IdempotencyCache();
  const guard = options.nonceGuard;
  // Keep injected shared caches isolated across upstreams and payment configurations.
  const namespace = createHash("sha256")
    .update(
      JSON.stringify([
        config.upstream,
        config.chain.network,
        config.chain.asset,
        config.payTo,
        config.price,
        config.authHeader,
        config.authValue,
        config.facilitatorUrl,
      ]),
    )
    .digest("hex");
  const facilitator: FacilitatorClient = {
    getSupported: () => base.getSupported(),
    verify: async (payload, requirements) => {
      const observed = await base.verify(payload, requirements);
      // The x402 middleware reads the returned result's `isValid` again after
      // this wrapper decides whether to reserve the nonce. Snapshot every field
      // once so admission, nonce reservation and settlement all observe the
      // same verification result even when it is accessor-backed.
      const result: typeof observed = { ...observed };
      // Spread skips prototype getters and non-enumerable SDK fields. Only
      // fill missing fields so an own getter is never evaluated twice.
      for (const field of [
        "isValid",
        "payer",
        "invalidReason",
        "invalidMessage",
        "extensions",
        "extensionResponses",
        "extra",
      ] as const) {
        if (!Object.hasOwn(result, field) && field in observed) {
          Object.defineProperty(result, field, {
            value: observed[field],
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      const scope = storage.getStore();
      if (result.isValid && guard && scope) {
        const authorization = readAuthorization(payload);
        const verifiedPayer = result.payer;
        const rawPayer =
          verifiedPayer !== undefined ? verifiedPayer : authorization?.from;
        const payer = nonEmptyString(rawPayer);
        const nonce = nonEmptyString(authorization?.nonce);
        const reservation = payer && nonce ? guard.reserve(payer, nonce) : null;
        if (!payer || !nonce || !reservation) {
          return {
            isValid: false,
            invalidReason: "payment_nonce_replay_detected",
          };
        }
        scope.lease = { payer, nonce, settling: false, reservation };
      }
      return result;
    },
    settle: async (payload, requirements) => {
      const lease = storage.getStore()?.lease;
      // Reserve conservatively before settlement: a transport failure may hide a successful charge.
      if (lease && guard) {
        // If commit rejects its clock sample, the request finally block still
        // releases this in-flight reservation instead of leaking the nonce.
        lease.reservation.commit();
        lease.settling = true;
      }
      return base.settle(payload, requirements);
    },
  };

  async function run(c: Context, next: () => Promise<Response | void>) {
    const rawKey = c.req.header("idempotency-key");
    // 显式空字段也须校验；只有真正未传键时才允许不启用可选重放缓存。
    if (rawKey !== undefined && !cache.validateKey(rawKey))
      return c.json({ error: "invalid_idempotency_key" }, 400);
    const signature =
      c.req.header("payment-signature") ?? c.req.header("x-payment");
    let key: string | undefined;
    // A user-supplied key alone is never a credential for a paid response.
    if (rawKey && signature) {
      let body: Uint8Array;
      const controller = new AbortController();
      const onAbort = () => controller.abort(c.req.raw.signal.reason);
      c.req.raw.signal.addEventListener("abort", onAbort, { once: true });
      if (c.req.raw.signal.aborted) onAbort();
      const timer = setTimeout(() => controller.abort(), config.timeoutMs);
      try {
        body = await readLimited(
          c.req.raw.clone().body,
          config.maxBodyBytes,
          controller.signal,
        );
      } catch (error) {
        if (controller.signal.aborted)
          return c.json({ error: "request_timeout_or_abort" }, 408);
        // 指纹阶段先于 proxy 读取；只记录已确认的超限，读取错误不等于正文过大。
        if (error instanceof BodyTooLarge) onRequestTooLarge?.();
        return c.json({ error: "idempotency_request_body_unavailable" }, 413);
      } finally {
        clearTimeout(timer);
        c.req.raw.signal.removeEventListener("abort", onAbort);
      }
      const headers = cleanHeaders(c.req.raw.headers, config.authHeader);
      headers.delete("x-request-id");
      headers.set("accept-encoding", "identity");
      const fingerprint = createHash("sha256")
        .update(
          JSON.stringify([
            c.req.method,
            c.req.url,
            [...headers].sort(([a], [b]) => a.localeCompare(b)),
          ]),
        )
        .update(body)
        .digest("hex");
      key = createHash("sha256")
        .update(JSON.stringify([namespace, rawKey, signature]))
        .digest("hex");
      const state = cache.acquire(key, undefined, undefined, fingerprint);
      if (state.status === "in_flight" || state.status === "conflict")
        return c.json({ error: "idempotency_conflict" }, 409);
      if (state.status === "cached") {
        const headers = new Headers(state.response.headers);
        headers.set("idempotent-replayed", "true");
        headers.set("cache-control", "no-store");
        return new Response(
          isNullBodyResponse(c.req.method, state.response.statusCode)
            ? null
            : (state.response.body as BodyInit),
          {
            status: state.response.statusCode,
            headers,
          },
        );
      }
    }
    const scope: Scope = {};
    try {
      // Exact, previously settled retries have already returned above. Cache
      // misses still obey nonce protection, including when the user key changes.
      if (guard && signature && signature.length <= 65536) {
        try {
          const parsed: unknown = JSON.parse(
            Buffer.from(signature, "base64").toString(),
          );
          const auth = readAuthorization(parsed);
          const payer = nonEmptyString(auth?.from);
          const nonce = nonEmptyString(auth?.nonce);
          if (payer && nonce && guard.check(payer, nonce) === "CONSUMED") {
            return c.json(
              {
                error: "payment_nonce_replay_detected",
                message:
                  "Payment nonce already consumed or currently in-flight",
              },
              402,
            );
          }
        } catch {
          // The x402 middleware produces the canonical invalid-payment response.
        }
      }
      const result = await storage.run(scope, next);
      const response = result instanceof Response ? result : c.res;
      if (
        key &&
        ((response.status >= 200 && response.status < 300) ||
          response.status === 304) &&
        response.headers.has("payment-response")
      ) {
        try {
          const body = isNullBodyResponse(c.req.method, response.status)
            ? new Uint8Array()
            : new Uint8Array(await response.clone().arrayBuffer());
          cache.complete(key, response.status, response.headers, body);
        } catch {
          // Settlement already succeeded; never replace a paid response if caching fails.
        }
      }
      return result;
    } finally {
      // Completed responses survive release; failed or rejected reservations do not.
      if (key) cache.release(key);
      if (scope.lease && !scope.lease.settling)
        scope.lease.reservation.release();
    }
  }
  return { facilitator, run };
}
