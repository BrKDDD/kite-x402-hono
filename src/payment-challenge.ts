import { resolveNetwork } from "./networks.js";

export interface PaymentChallengeOptions {
  url: string;
  /** Defaults to GET. POST must be selected explicitly. */
  method?: "GET" | "POST";
  /** Serialized JSON text for POST only, at most 16 KiB of UTF-8. */
  jsonBody?: string;
  expectedNetwork: string;
  /** Exact positive atomic token amount, not a decimal USD price. */
  expectedAmount: string;
  expectedPayTo: string;
  timeoutMs?: number;
  /** Cancel an in-progress check without exposing the abort reason. */
  signal?: AbortSignal;
}
export type PaymentChallengeCode =
  | "ok"
  | "unreachable"
  | "timeout"
  | "cancelled"
  | "redirect"
  | "not_payment_required"
  | "missing_header"
  | "invalid_challenge"
  | "protocol_mismatch"
  | "network_mismatch"
  | "asset_mismatch"
  | "amount_mismatch"
  | "recipient_mismatch";
export interface PaymentChallengeReport {
  ok: boolean;
  scope: "unpaid-challenge-only";
  code: PaymentChallengeCode;
  status?: number;
  /** Each advertised alternative is checked independently. */
  alternatives: { index: number; code: PaymentChallengeCode }[];
  matchedIndex?: number;
}
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const amount = (v: unknown): v is string =>
  typeof v === "string" && /^[1-9]\d{0,77}$/.test(v) && BigInt(v) < 1n << 256n;
const address = (v: unknown): v is string =>
  typeof v === "string" &&
  /^0x[\da-fA-F]{40}$/.test(v) &&
  !/^0x0{40}$/i.test(v);

/** Inspect an operator-supplied paid GET or POST endpoint without signing or paying.
 * Do not expose this operator tool as an arbitrary-URL public endpoint.
 */
export async function checkPaymentChallenge(
  options: PaymentChallengeOptions,
  fetchFn: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<PaymentChallengeReport> {
  let url: URL;
  try {
    const target = options.url;
    url = new URL(target);
    // URL parsing can repair missing slashes or join a split hostname.
    // Check the raw target before sending a diagnostic request.
    if (
      ["http:", "https:"].includes(url.protocol) &&
      (!/^https?:\/\/[^/\\?#\s]/i.test(target) ||
        /[\t\r\n]/.test(target) ||
        // HTTP URL parsing treats a raw backslash as a slash before the query.
        /^[^?#]*\\/.test(target))
    )
      throw new Error("Invalid endpoint authority");
  } catch {
    throw new Error("Supply a valid HTTP(S) payment endpoint URL.");
  }
  if (
    url.username ||
    url.password ||
    // The serialized URL retains # for empty fragments, unlike url.hash.
    url.href.includes("#") ||
    !["https:", "http:"].includes(url.protocol) ||
    (url.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  )
    throw new Error(
      "Use HTTPS without credentials or fragment; localhost HTTP is allowed.",
    );
  const chain = resolveNetwork(options.expectedNetwork);
  if (!chain)
    throw new Error("Select an expected Kite mainnet or testnet network.");
  // Accessors can return different values on each read. Compare the values we validate.
  const expectedAmount = options.expectedAmount;
  if (!amount(expectedAmount))
    throw new Error(
      "Expected amount must be a canonical positive uint256 atomic amount.",
    );
  const payTo = options.expectedPayTo;
  if (!address(payTo))
    throw new Error("Expected recipient must be a nonzero EVM address.");
  const expectedPayTo = payTo.toLowerCase();
  const timeoutMs = options.timeoutMs ?? 5000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000)
    throw new Error("Challenge timeout must be 1–300000 milliseconds.");
  const { method = "GET", jsonBody } = options;
  if (method !== "GET" && method !== "POST")
    throw new Error("Challenge method must be GET or POST.");
  if (jsonBody !== undefined) {
    if (method !== "POST") throw new Error("JSON body requires explicit POST.");
    if (
      typeof jsonBody !== "string" ||
      jsonBody.length > 16384 ||
      Buffer.byteLength(jsonBody, "utf8") > 16384
    )
      throw new Error("JSON body must be text of at most 16384 UTF-8 bytes.");
    try {
      JSON.parse(jsonBody);
    } catch {
      throw new Error("JSON body must contain valid JSON.");
    }
  }
  const controller = new AbortController();
  const signal = options.signal;
  let stopped: "timeout" | "cancelled" | undefined;
  let finishStop!: (value: undefined) => void;
  const interrupted = new Promise<undefined>((resolve) => {
    finishStop = resolve;
  });
  const stop = (code: "timeout" | "cancelled") => {
    if (stopped) return;
    stopped = code;
    finishStop(undefined);
    controller.abort();
  };
  const onAbort = () => stop("cancelled");
  const discard = (value: Response | undefined) => {
    // Cleanup must never replace a diagnostic, even for a custom fetch response.
    try {
      void value?.body?.cancel().catch(() => {});
    } catch {
      /* best effort */
    }
  };
  const deadline = performance.now() + timeoutMs;
  const checkDeadline = () => {
    // Promise reactions can run before a delayed timer after synchronous work.
    if (!stopped && performance.now() >= deadline) stop("timeout");
  };
  const timer = setTimeout(() => stop("timeout"), timeoutMs);
  signal?.addEventListener("abort", onAbort, { once: true });
  let response: Response | undefined;
  let responseStatus: number | undefined;
  const alternatives: PaymentChallengeReport["alternatives"] = [];
  const report = (
    code: PaymentChallengeCode,
    matchedIndex?: number,
  ): PaymentChallengeReport => ({
    ok: code === "ok",
    scope: "unpaid-challenge-only",
    code,
    ...(responseStatus !== undefined ? { status: responseStatus } : {}),
    alternatives,
    ...(matchedIndex === undefined ? {} : { matchedIndex }),
  });
  try {
    if (signal?.aborted) stop("cancelled");
    if (stopped) return report(stopped);
    const pending = Promise.resolve(
      fetchFn(url.href, {
        method,
        credentials: "omit",
        redirect: "manual",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          // Revalidate stored challenges after price or recipient changes.
          "Cache-Control": "no-cache, no-store",
          ...(jsonBody !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        },
        ...(jsonBody !== undefined ? { body: jsonBody } : {}),
        signal: controller.signal,
      }),
    ).then((value) => {
      checkDeadline();
      // A non-cooperative fetch may return after this function already finished.
      if (stopped) {
        discard(value);
        return undefined;
      }
      return value;
    });
    response = await Promise.race([pending, interrupted]);
    if (stopped) return report(stopped);
    if (!response) return report("unreachable");
    // Classify and report the same single status observation, even for a
    // custom fetch response whose status accessor is stateful or throws.
    const status = response.status;
    responseStatus = status;
    if (status >= 300 && status < 400) return report("redirect");
    if (status !== 402) return report("not_payment_required");
    const header = response.headers.get("payment-required");
    if (!header) return report("missing_header");
    // Bound decoded input and reject permissive Buffer base64 decoding aliases.
    if (
      header.length > 65536 ||
      header.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        header,
      )
    )
      return report("invalid_challenge");
    const bytes = Buffer.from(header, "base64");
    if (bytes.toString("base64") !== header) return report("invalid_challenge");
    const body: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (!object(body)) return report("invalid_challenge");
    if (body.x402Version !== 2) return report("protocol_mismatch");
    if (
      !Array.isArray(body.accepts) ||
      body.accepts.length === 0 ||
      body.accepts.length > 100
    )
      return report("invalid_challenge");
    for (const [index, entry] of body.accepts.entries()) {
      let code: PaymentChallengeCode;
      if (
        !object(entry) ||
        !amount(entry.amount) ||
        !address(entry.payTo) ||
        typeof entry.asset !== "string" ||
        !/^0x[\da-fA-F]{40}$/.test(entry.asset) ||
        typeof entry.network !== "string" ||
        !Number.isSafeInteger(entry.maxTimeoutSeconds) ||
        (entry.maxTimeoutSeconds as number) <= 0
      )
        code = "invalid_challenge";
      else if (entry.scheme !== "exact") code = "protocol_mismatch";
      else if (entry.network !== chain.network) code = "network_mismatch";
      else if (entry.asset.toLowerCase() !== chain.asset.toLowerCase())
        code = "asset_mismatch";
      else if (entry.amount !== expectedAmount) code = "amount_mismatch";
      else if (entry.payTo.toLowerCase() !== expectedPayTo)
        code = "recipient_mismatch";
      else code = "ok";
      alternatives.push({ index, code });
    }
    const match = alternatives.find((entry) => entry.code === "ok");
    return match ? report("ok", match.index) : report(alternatives[0]!.code);
  } catch {
    if (!response) checkDeadline();
    return report(stopped ?? (response ? "invalid_challenge" : "unreachable"));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    discard(response);
  }
}

export function formatPaymentChallenge(report: PaymentChallengeReport): string {
  // Presence and display must use one status observation.
  const status = report.status;
  return [
    report.ok
      ? "Payment challenge checks passed."
      : "Payment challenge checks failed.",
    `Result: ${report.code}${status ? ` (HTTP ${status})` : ""}`,
    ...report.alternatives.map((a) => `Alternative ${a.index}: ${a.code}`),
    "No payment was signed or sent. This does not prove wallet ownership or successful settlement.",
  ].join("\n");
}
