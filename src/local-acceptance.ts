import { loadConfig } from "./config.js";
import { checkConfig } from "./config-preflight.js";
import { probeService } from "./service-probe.js";
import { checkPaymentChallenge } from "./payment-challenge.js";
import { KITE_NETWORKS } from "./networks.js";
import { hasNoStore } from "./cache-control.js";

export interface LocalAcceptanceReport {
  ok: boolean;
  scope: "local-simulation-only";
  checks: { name: string; ok: boolean }[];
  paymentCalls: { verify: number; upstream: number; settle: number };
}

/** Repeatable local HTTP acceptance; no environment, wallets or external services.
 * The simulated facilitator refuses all payment operations.
 */
export async function runLocalAcceptance(): Promise<LocalAcceptanceReport> {
  // 仅实际模拟验收需要网关；帮助和参数错误不应加载支付运行依赖。
  const { createApp } = await import("./app.js");
  const checks: LocalAcceptanceReport["checks"] = [];
  const paymentCalls = { verify: 0, upstream: 0, settle: 0 };
  const env = {
    PAY_TO: "0x1234567890123456789012345678901234567890",
    KITE_NETWORK: "testnet",
    PRICE_USD: "0.001",
    UPSTREAM_URL: "http://127.0.0.1:1",
    FACILITATOR_URL: "http://127.0.0.1:1",
    LOG_ENABLED: "false",
  };
  const expectedAmount = "1000000000000000";
  const record = (name: string, ok: boolean) => checks.push({ name, ok });
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    const preflight = checkConfig(env);
    record(
      "valid_configuration",
      preflight.ok &&
        preflight.summary?.network === "eip155:2368" &&
        preflight.summary.asset === "pieUSD" &&
        preflight.summary.priceAtomic === expectedAmount,
    );
    const invalid = checkConfig({ ...env, PAY_TO: "invalid" });
    record(
      "invalid_configuration_rejected",
      !invalid.ok && invalid.errors.some((e) => e.field === "PAY_TO"),
    );
    let capabilitiesRequested = false;
    const app = createApp(loadConfig(env), {
      facilitator: {
        getSupported: async () => {
          capabilitiesRequested = true;
          return {
            kinds: [
              {
                x402Version: 2,
                scheme: "exact",
                network: KITE_NETWORKS.testnet.network,
              },
            ],
            extensions: [],
            signers: {},
          };
        },
        verify: async () => {
          paymentCalls.verify++;
          throw new Error("Simulation forbids verification");
        },
        settle: async () => {
          paymentCalls.settle++;
          throw new Error("Simulation forbids settlement");
        },
      },
      fetchUpstream: async () => {
        paymentCalls.upstream++;
        throw new Error("Simulation forbids upstream delivery");
      },
      logSink: () => {},
    });
    const postBody = '{"prompt":"本地 POST 验收","stream":false}';
    const postBytes = Buffer.from(postBody, "utf8");
    // Unpaid GET diagnostics must not carry credentials or a payment header,
    // matching the fidelity rule already applied to the POST diagnostics.
    const credentialHeaders = [
      "authorization",
      "cookie",
      "payment-signature",
      "x-payment",
    ];
    const credentialsAbsent = (headers: Headers) =>
      credentialHeaders.every((name) => !headers.has(name));
    const diagnosticPaths = ["/healthz", "/readyz", "/.well-known/x402"];
    const validDiagnosticGets = new Map<string, boolean>();
    let echoRequests = 0;
    let echoQueryAbsent = false;
    let echoCredentialsAbsent = false;
    let postRequests = 0;
    let postPreserved = true;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        if (
          request.method === "GET" &&
          diagnosticPaths.includes(url.pathname)
        ) {
          // Each path must receive exactly one query-free GET per probe run.
          validDiagnosticGets.set(
            url.pathname,
            !validDiagnosticGets.has(url.pathname) &&
              url.search === "" &&
              credentialsAbsent(request.headers),
          );
        }
        if (url.pathname === "/v1/echo") {
          echoRequests++;
          echoQueryAbsent = url.search === "";
          echoCredentialsAbsent = credentialsAbsent(request.headers);
          if (request.method !== "GET")
            return new Response(null, { status: 405 });
        }
        if (url.pathname === "/v1/post-check") {
          postRequests++;
          const preserved =
            request.method === "POST" &&
            url.search === "" &&
            request.headers.get("content-type") === "application/json" &&
            !request.headers.has("content-encoding") &&
            !request.headers.has("authorization") &&
            !request.headers.has("cookie") &&
            !request.headers.has("payment-signature") &&
            !request.headers.has("x-payment") &&
            Buffer.from(await request.clone().arrayBuffer()).equals(postBytes);
          postPreserved = postPreserved && preserved;
          if (request.method !== "POST")
            return new Response(null, { status: 405 });
        }
        return app.fetch(request);
      },
    });
    const origin = server.url.origin;
    capabilitiesRequested = false;
    const uncacheableHealthPaths = new Set<string>();
    const probe = await probeService(
      { origin, expectedNetwork: "testnet", timeoutMs: 2000 },
      async (url, init) => {
        const response = await fetch(url, init);
        if (hasNoStore(response.headers.get("cache-control")))
          uncacheableHealthPaths.add(new URL(url).pathname);
        return response;
      },
    );
    // Score required paths before the control run can add observations.
    for (const path of diagnosticPaths) {
      const requiresNoStore = path === "/healthz" || path === "/readyz";
      const matches = probe.checks.filter(
        (result) =>
          result.path === path &&
          (!requiresNoStore || uncacheableHealthPaths.has(path)),
      );
      record(
        `service:${path}`,
        matches.length === 1 &&
          matches[0]?.ok === true &&
          validDiagnosticGets.get(path) === true &&
          (path !== "/readyz" || capabilitiesRequested),
      );
    }
    validDiagnosticGets.clear();
    const mismatch = await probeService({
      origin,
      expectedNetwork: "mainnet",
      timeoutMs: 2000,
    });
    record(
      "wrong_network_rejected",
      !mismatch.ok &&
        mismatch.checks.length === diagnosticPaths.length &&
        diagnosticPaths.every(
          (path) =>
            validDiagnosticGets.get(path) === true &&
            mismatch.checks.some(
              (check) =>
                check.path === path &&
                !check.ok &&
                check.code === "network_mismatch",
            ),
        ),
    );
    const policy = {
      url: `${origin}/v1/echo`,
      expectedNetwork: "testnet",
      expectedAmount,
      expectedPayTo: env.PAY_TO,
      timeoutMs: 2000,
    };
    // Check each call so an extra request cannot hide a skipped one.
    let before = echoRequests;
    const challenge = await checkPaymentChallenge(policy);
    record(
      "unpaid_challenge_matches",
      echoRequests === before + 1 &&
        echoQueryAbsent &&
        echoCredentialsAbsent &&
        challenge.ok &&
        challenge.status === 402,
    );
    before = echoRequests;
    const wrongAmount = await checkPaymentChallenge({
      ...policy,
      expectedAmount: "1",
    });
    record(
      "wrong_amount_rejected",
      echoRequests === before + 1 &&
        echoQueryAbsent &&
        echoCredentialsAbsent &&
        !wrongAmount.ok &&
        wrongAmount.code === "amount_mismatch",
    );
    before = echoRequests;
    const wrongRecipient = await checkPaymentChallenge({
      ...policy,
      expectedPayTo: "0x0000000000000000000000000000000000000001",
    });
    record(
      "wrong_recipient_rejected",
      echoRequests === before + 1 &&
        echoQueryAbsent &&
        echoCredentialsAbsent &&
        !wrongRecipient.ok &&
        wrongRecipient.code === "recipient_mismatch",
    );
    const postPolicy = {
      ...policy,
      url: `${origin}/v1/post-check`,
      method: "POST" as const,
      jsonBody: postBody,
    };
    // Check each POST diagnostic separately so a duplicate request on the
    // first call cannot hide a skipped request on the second call.
    let beforePost = postRequests;
    const post = await checkPaymentChallenge(postPolicy);
    const firstPostRequests = postRequests - beforePost;
    record("post_challenge_matches", post.ok && post.status === 402);
    beforePost = postRequests;
    const postWrongAmount = await checkPaymentChallenge({
      ...postPolicy,
      expectedAmount: "1",
    });
    const secondPostRequests = postRequests - beforePost;
    record(
      "post_wrong_amount_rejected",
      !postWrongAmount.ok && postWrongAmount.code === "amount_mismatch",
    );
    record(
      "post_request_preserved",
      postRequests === 2 &&
        firstPostRequests === 1 &&
        secondPostRequests === 1 &&
        postPreserved,
    );
  } catch {
    // Never include raw exception messages or local configuration in evidence.
    record("acceptance_execution", false);
  } finally {
    if (server) {
      try {
        await server.stop(true);
      } catch {
        record("server_cleanup", false);
      }
    }
  }
  record(
    "no_payment_operations",
    Object.values(paymentCalls).every((count) => count === 0),
  );
  return {
    ok: checks.every((check) => check.ok),
    scope: "local-simulation-only",
    checks,
    paymentCalls,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const usage = "Usage: bun dist/local-acceptance.js [--json | --help | -h]";
  if (
    args.some((arg) => arg !== "--json" && arg !== "--help" && arg !== "-h")
  ) {
    console.error(usage);
    process.exitCode = 1;
  } else if (args.includes("--help") || args.includes("-h")) {
    console.log(
      `${usage}\nRun unpaid Kite testnet diagnostics with a simulated facilitator.\n--json  Print the diagnostic results as JSON.`,
    );
  } else {
    const report = await runLocalAcceptance();
    console.log(
      args.includes("--json")
        ? JSON.stringify(report)
        : [
            "Local simulation only — no wallet, payment or on-chain settlement.",
            ...report.checks.map((c) => `${c.ok ? "PASS" : "FAIL"} ${c.name}`),
            report.ok ? "Local acceptance passed." : "Local acceptance failed.",
          ].join("\n"),
    );
    process.exitCode = report.ok ? 0 : 1;
  }
}
