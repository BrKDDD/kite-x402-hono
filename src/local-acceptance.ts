import { loadConfig } from "./config.js";
import { checkConfig } from "./config-preflight.js";
import { probeService } from "./service-probe.js";
import { checkPaymentChallenge } from "./payment-challenge.js";
import { KITE_NETWORKS } from "./networks.js";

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
  const record = (name: string, ok: boolean) => checks.push({ name, ok });
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    const preflight = checkConfig(env);
    record("valid_configuration", preflight.ok);
    const invalid = checkConfig({ ...env, PAY_TO: "invalid" });
    record(
      "invalid_configuration_rejected",
      !invalid.ok && invalid.errors.some((e) => e.field === "PAY_TO"),
    );
    const app = createApp(loadConfig(env), {
      facilitator: {
        getSupported: async () => ({
          kinds: [
            {
              x402Version: 2,
              scheme: "exact",
              network: KITE_NETWORKS.testnet.network,
            },
          ],
          extensions: [],
          signers: {},
        }),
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
    let postRequests = 0;
    let postPreserved = true;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        if (new URL(request.url).pathname === "/v1/post-check") {
          postRequests++;
          const preserved =
            request.method === "POST" &&
            request.headers.get("content-type") === "application/json" &&
            !request.headers.has("authorization") &&
            !request.headers.has("cookie") &&
            !request.headers.has("payment-signature") &&
            !request.headers.has("x-payment") &&
            (await request.clone().text()) === postBody;
          postPreserved = postPreserved && preserved;
          if (request.method !== "POST")
            return new Response(null, { status: 405 });
        }
        return app.fetch(request);
      },
    });
    const origin = server.url.origin;
    const probe = await probeService({
      origin,
      expectedNetwork: "testnet",
      timeoutMs: 2000,
    });
    for (const result of probe.checks)
      record(`service:${result.path}`, result.ok);
    const mismatch = await probeService({
      origin,
      expectedNetwork: "mainnet",
      timeoutMs: 2000,
    });
    record(
      "wrong_network_rejected",
      !mismatch.ok &&
        mismatch.checks.every((c) => c.code === "network_mismatch"),
    );
    const policy = {
      url: `${origin}/v1/echo`,
      expectedNetwork: "testnet",
      expectedAmount: "1000000000000000",
      expectedPayTo: env.PAY_TO,
      timeoutMs: 2000,
    };
    const challenge = await checkPaymentChallenge(policy);
    record(
      "unpaid_challenge_matches",
      challenge.ok && challenge.status === 402,
    );
    const wrongAmount = await checkPaymentChallenge({
      ...policy,
      expectedAmount: "1",
    });
    record(
      "wrong_amount_rejected",
      !wrongAmount.ok && wrongAmount.code === "amount_mismatch",
    );
    const wrongRecipient = await checkPaymentChallenge({
      ...policy,
      expectedPayTo: "0x0000000000000000000000000000000000000001",
    });
    record(
      "wrong_recipient_rejected",
      !wrongRecipient.ok && wrongRecipient.code === "recipient_mismatch",
    );
    const postPolicy = {
      ...policy,
      url: `${origin}/v1/post-check`,
      method: "POST" as const,
      jsonBody: postBody,
    };
    const post = await checkPaymentChallenge(postPolicy);
    record("post_challenge_matches", post.ok && post.status === 402);
    const postWrongAmount = await checkPaymentChallenge({
      ...postPolicy,
      expectedAmount: "1",
    });
    record(
      "post_wrong_amount_rejected",
      !postWrongAmount.ok && postWrongAmount.code === "amount_mismatch",
    );
    record("post_request_preserved", postRequests === 2 && postPreserved);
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
  const usage = "Usage: bun dist/local-acceptance.js [--json | --help]";
  if (args.some((arg) => arg !== "--json" && arg !== "--help")) {
    console.error(usage);
    process.exitCode = 1;
  } else if (args.includes("--help")) {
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
