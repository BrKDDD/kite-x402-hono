import { parsePrice, resolveNetwork, type KiteNetwork } from "./networks.js";
import { readLimited } from "./proxy.js";

export interface ServiceProbeOptions {
  origin: string;
  expectedNetwork: string;
  /** Compare advertised health and readiness prices against discovery. */
  checkPriceConsistency?: boolean;
  /** Deadline per endpoint, including its body; default 5000, max 300000 ms. */
  timeoutMs?: number;
}
export type ServiceProbeCode =
  | "ok"
  | "unreachable"
  | "timeout"
  | "redirect"
  | "http_error"
  | "invalid_response"
  | "network_mismatch"
  | "asset_mismatch"
  | "protocol_mismatch"
  | "maintenance_mode"
  | "facilitator_unavailable"
  | "network_not_offered";
export interface ServiceEndpointResult {
  path: string;
  ok: boolean;
  code: ServiceProbeCode;
  status?: number;
}
export interface ServiceProbeReport {
  ok: boolean;
  scope: "gateway-diagnostics-only";
  expectedNetwork: string;
  checks: ServiceEndpointResult[];
}
type FetchProbe = (url: string, init: RequestInit) => Promise<Response>;
const paths = ["/healthz", "/readyz", "/.well-known/x402"] as const;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function discard(response: Response | undefined): void {
  // Cleanup must never replace an endpoint diagnostic, even for a custom fetch response.
  // Read the body getter inside the guard so a hostile Response cannot escape either.
  try {
    void response?.body?.cancel().catch(() => {});
  } catch {
    /* best effort */
  }
}
function validate(
  path: string,
  body: unknown,
  chain: KiteNetwork,
  status: number,
): ServiceProbeCode {
  if (
    path === "/readyz" &&
    status === 503 &&
    object(body) &&
    body.ok === false
  ) {
    if (
      body.error === "maintenance_mode" ||
      body.error === "facilitator_unavailable" ||
      body.error === "network_not_offered"
    )
      return body.error;
  }
  if (status !== 200) return "http_error";
  if (!object(body) || typeof body.network !== "string")
    return "invalid_response";
  if (body.network !== chain.network) return "network_mismatch";
  if (path !== "/.well-known/x402") {
    if (body.ok !== true) return "invalid_response";
    return body.asset === chain.symbol ? "ok" : "asset_mismatch";
  }
  if (body.x402Version !== 2 || body.scheme !== "exact")
    return "protocol_mismatch";
  if (!object(body.asset) || typeof body.asset.address !== "string")
    return "invalid_response";
  if (
    body.asset.address.toLowerCase() !== chain.asset.toLowerCase() ||
    body.asset.decimals !== chain.decimals
  )
    return "asset_mismatch";
  if (
    !object(body.pricing) ||
    typeof body.pricing.atomicAmount !== "string" ||
    !/^\d{1,78}$/.test(body.pricing.atomicAmount) ||
    BigInt(body.pricing.atomicAmount) <= 0n ||
    BigInt(body.pricing.atomicAmount) >= 1n << 256n ||
    typeof body.pricing.payTo !== "string" ||
    !/^0x[\da-fA-F]{40}$/.test(body.pricing.payTo) ||
    /^0x0{40}$/i.test(body.pricing.payTo)
  )
    return "invalid_response";
  // 已提供的美元字段必须与同一网络的原子金额一致；省略该可选字段仍兼容旧响应。
  if ("usd" in body.pricing) {
    if (typeof body.pricing.usd !== "string") return "invalid_response";
    try {
      if (
        BigInt(parsePrice(body.pricing.usd, chain).amount) !==
        BigInt(body.pricing.atomicAmount)
      )
        return "invalid_response";
    } catch {
      return "invalid_response";
    }
  }
  return "ok";
}

/** Validate probe options before sending requests. Shared by single and batch probes. */
export function validateServiceProbe(options: ServiceProbeOptions) {
  const origin = options.origin.trim();
  let url: URL;
  try {
    // URL accepts a missing or extra slash and can interpret a path as a host.
    if (!/^https?:\/\/[^/\\?#\s]/i.test(origin) || /[\t\r\n]/.test(origin))
      throw new Error("Invalid origin authority");
    url = new URL(origin);
  } catch {
    throw new Error("Supply a valid service HTTP(S) origin.");
  }
  // Inspect the supplied path because URL parsing can normalize it to "/".
  const hasExplicitPath = /^https?:\/\/[^/\\?#]*[/\\][^?#]/i.test(origin);
  // The serialized URL retains delimiters for empty queries and fragments.
  if (
    url.username ||
    url.password ||
    url.href.includes("?") ||
    url.href.includes("#") ||
    hasExplicitPath ||
    url.pathname !== "/" ||
    !["https:", "http:"].includes(url.protocol) ||
    (url.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  )
    throw new Error(
      "Use an HTTPS origin without credentials, path, query or fragment; localhost HTTP is allowed.",
    );
  const chain = resolveNetwork(options.expectedNetwork);
  if (!chain)
    throw new Error("Select an expected Kite mainnet or testnet network.");
  const timeoutMs = options.timeoutMs ?? 5000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000)
    throw new Error("Probe timeout must be 1–300000 milliseconds.");
  const checkPriceConsistency = options.checkPriceConsistency === true;
  return { url, chain, timeoutMs, checkPriceConsistency };
}

/** Read only the wrapper's three public endpoints, without credentials or redirects.
 * An operator-supplied target is required; do not expose this as an arbitrary-URL web endpoint.
 */
export async function probeService(
  options: ServiceProbeOptions,
  fetchFn: FetchProbe = fetch,
): Promise<ServiceProbeReport> {
  const { url, chain, timeoutMs, checkPriceConsistency } =
    validateServiceProbe(options);
  const observations = await Promise.all(
    paths.map(async (path) => {
      const controller = new AbortController();
      const startedAt = performance.now();
      let expire!: () => void;
      const deadline = new Promise<never>((_, reject) => {
        expire = reject;
      });
      const timer = setTimeout(() => {
        controller.abort();
        expire();
      }, timeoutMs);
      let response: Response | undefined;
      let status: number | undefined;
      let code: ServiceProbeCode;
      let priceAtomic: bigint | undefined;
      try {
        const pending = Promise.resolve(
          fetchFn(new URL(path, url.origin).href, {
            method: "GET",
            redirect: "manual",
            credentials: "omit",
            cache: "no-store",
            // Ask intermediaries to revalidate even when fetch has no local cache.
            headers: {
              Accept: "application/json",
              "Cache-Control": "no-cache, no-store",
            },
            signal: controller.signal,
          }),
        ).then((result) => {
          // The report may already be complete when a custom fetch returns.
          if (controller.signal.aborted)
            void result.body?.cancel().catch(() => {});
          return result;
        });
        response = await Promise.race([pending, deadline]);
        // Keep classification and reporting consistent across async body reads.
        status = response.status;
        if (status >= 300 && status < 400) code = "redirect";
        else if (status !== 200 && !(path === "/readyz" && status === 503))
          code = "http_error";
        else {
          const bytes = await readLimited(
            response.body,
            65536,
            controller.signal,
          );
          const body: unknown = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          );
          code = validate(path, body, chain, status);
          if (checkPriceConsistency && code === "ok" && object(body)) {
            if (path === "/.well-known/x402") {
              const pricing = body.pricing as { atomicAmount: string };
              priceAtomic = BigInt(pricing.atomicAmount);
            } else if ("price" in body) {
              if (typeof body.price !== "string") code = "invalid_response";
              else priceAtomic = BigInt(parsePrice(body.price, chain).amount);
            }
          }
        }
      } catch {
        code = controller.signal.aborted
          ? "timeout"
          : status === 503
            ? "http_error"
            : response
              ? "invalid_response"
              : "unreachable";
      } finally {
        clearTimeout(timer);
        // Promise continuations may run before an overdue timer callback.
        if (performance.now() - startedAt >= timeoutMs) {
          controller.abort();
          code = "timeout";
        }
        // Do not wait for a remote producer's cancellation to complete.
        discard(response);
      }
      const result: ServiceEndpointResult = {
        path,
        ok: code === "ok",
        code,
        ...(status === undefined ? {} : { status }),
      };
      return { result, priceAtomic: result.ok ? priceAtomic : undefined };
    }),
  );
  const discoveryPrice = observations.find(
    ({ result }) => result.path === "/.well-known/x402",
  )?.priceAtomic;
  const checks = observations.map(
    ({ result, priceAtomic }): ServiceEndpointResult => {
      if (
        discoveryPrice !== undefined &&
        priceAtomic !== undefined &&
        priceAtomic !== discoveryPrice
      )
        return { ...result, ok: false, code: "invalid_response" };
      return result;
    },
  );
  return {
    ok: checks.every((check) => check.ok),
    scope: "gateway-diagnostics-only",
    expectedNetwork: chain.network,
    checks,
  };
}

export function formatServiceProbe(report: ServiceProbeReport): string {
  return [
    report.ok ? "Service diagnostics passed." : "Service diagnostics failed.",
    `Expected Kite network: ${report.expectedNetwork}`,
    ...report.checks.map((c) => {
      const { ok, path, code, status } = c;
      return `${ok ? "PASS" : "FAIL"} ${path}: ${code}${status ? ` (HTTP ${status})` : ""}`;
    }),
    "These endpoint reports do not prove upstream readiness, wallet ownership or successful payment settlement.",
  ].join("\n");
}
