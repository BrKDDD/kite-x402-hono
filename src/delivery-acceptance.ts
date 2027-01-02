import type { PaymentPayload, PaymentRequired } from "@x402/core/types";
import { PaymentNonceReplayGuard } from "./nonce-guard.js";
import { loadConfig } from "./config.js";
import { hasNoStore } from "./cache-control.js";

const scenarios = [
  "unpaid",
  "invalid_payment",
  "success",
  "upstream_failure",
  "settlement_refused",
] as const;
type Scenario = (typeof scenarios)[number];
export interface DeliveryAcceptanceReport {
  ok: boolean;
  scope: "simulated-delivery-only";
  retries: {
    name: "cached_success" | "upstream_recovery" | "refused_nonce";
    ok: boolean;
    statuses: number[];
    events: string[];
  }[];
  /** Scenarios whose server cleanup failed. Kept separate from delivery verdicts. */
  cleanupFailures: Scenario[];
  scenarios: {
    name: Scenario;
    ok: boolean;
    status?: number;
    events: string[];
  }[];
}

function matchesSimulatedSettlement(receipt: string | null): boolean {
  if (!receipt) return false;
  try {
    const settlement = JSON.parse(Buffer.from(receipt, "base64").toString());
    return (
      settlement?.success === true &&
      settlement.transaction === "simulation-not-a-chain-transaction"
    );
  } catch {
    return false;
  }
}

function matchesRefusedSettlement(
  receipt: string | null,
  network: string,
  payer: string,
): boolean {
  if (!receipt) return false;
  try {
    const settlement = JSON.parse(Buffer.from(receipt, "base64").toString());
    return (
      settlement !== null &&
      typeof settlement === "object" &&
      !Array.isArray(settlement) &&
      settlement.success === false &&
      settlement.transaction === "" &&
      settlement.network === network &&
      settlement.payer === payer
    );
  } catch {
    return false;
  }
}

/** Local synthetic fixtures only. No cryptographic verification or chain calls. */
export async function runDeliveryAcceptance(): Promise<DeliveryAcceptanceReport> {
  // 仅实际模拟验收需要网关；帮助和参数错误不应加载支付运行依赖。
  const { createApp } = await import("./app.js");
  const retries: DeliveryAcceptanceReport["retries"] = [];
  const results: DeliveryAcceptanceReport["scenarios"] = [];
  const cleanupFailures: Scenario[] = [];
  for (const name of scenarios) {
    const events: string[] = [];
    let server: ReturnType<typeof Bun.serve> | undefined;
    let status: number | undefined;
    let ok = false;
    let recovered = false;
    try {
      const config = loadConfig({
        PAY_TO: "0x1234567890123456789012345678901234567890",
        KITE_NETWORK: "testnet",
        PRICE_USD: "0.001",
        UPSTREAM_URL: "http://127.0.0.1:1",
        FACILITATOR_URL: "http://127.0.0.1:1",
        LOG_ENABLED: "false",
      });
      const payer = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
      const app = createApp(config, {
        nonceGuard: new PaymentNonceReplayGuard(),
        facilitator: {
          getSupported: async () => ({
            kinds: [
              {
                x402Version: 2,
                scheme: "exact",
                network: config.chain.network,
              },
            ],
            extensions: [],
            signers: {},
          }),
          verify: async () => {
            events.push("verify");
            return name === "invalid_payment"
              ? { isValid: false, invalidReason: "synthetic_rejection" }
              : { isValid: true, payer };
          },
          settle: async () => {
            events.push("settle");
            return {
              success: name !== "settlement_refused",
              transaction:
                name === "settlement_refused"
                  ? ""
                  : "simulation-not-a-chain-transaction",
              network: config.chain.network,
              payer,
              ...(name === "settlement_refused"
                ? { errorReason: "synthetic_rejection" }
                : {}),
            };
          },
        },
        fetchUpstream: async () => {
          events.push("upstream");
          return name === "upstream_failure" && !recovered
            ? Response.json(
                { error: "synthetic_upstream_failure" },
                { status: 503 },
              )
            : Response.json({ result: "synthetic-protected-content" });
        },
        logSink: () => {},
      });
      server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
      const url = `${server.url}v1/echo`;
      const request = (headers?: HeadersInit) =>
        fetch(url, {
          redirect: "manual",
          credentials: "omit",
          signal: AbortSignal.timeout(2000),
          ...(headers ? { headers } : {}),
        });
      let response = await request();
      const encoded = response.headers.get("payment-required");
      // The initial body is unused, including when the challenge is invalid.
      try {
        void response.body?.cancel().catch(() => {});
      } catch {
        /* best effort */
      }
      if (
        response.status !== 402 ||
        !encoded ||
        events.length ||
        response.headers.has("payment-response")
      ) {
        status = response.status;
        throw new Error("Invalid initial challenge");
      }
      if (name === "unpaid") status = response.status;
      const challenge = JSON.parse(
        Buffer.from(encoded, "base64").toString(),
      ) as PaymentRequired;
      const accepted = challenge?.accepts?.[0];
      if (name === "unpaid") {
        ok =
          challenge?.x402Version === 2 &&
          Array.isArray(challenge.accepts) &&
          accepted?.scheme === "exact" &&
          accepted.network === config.chain.network &&
          // The loopback fixture quotes 0.001 pieUSD at 18 decimals.
          accepted.amount === "1000000000000000" &&
          accepted.payTo === config.payTo &&
          typeof accepted.asset === "string" &&
          accepted.asset.toLowerCase() === config.chain.asset.toLowerCase();
      } else {
        if (!accepted) throw new Error("Missing requirements");
        // Deliberately invalid cryptographic signature, accepted only by this isolated stub.
        const payload: PaymentPayload = {
          x402Version: 2,
          accepted,
          payload: {
            signature: "0xfixture",
            authorization: {
              from: payer,
              to: config.payTo,
              value: accepted.amount,
              validAfter: "0",
              validBefore: "9999999999",
              nonce: `0x${"00".repeat(32)}`,
            },
          },
        };
        const paidHeaders = {
          "idempotency-key": "synthetic-delivery-retry",
          "payment-signature": Buffer.from(JSON.stringify(payload)).toString(
            "base64",
          ),
        };
        response = await request(paidHeaders);
        status = response.status;
        const body = await response.text();
        const expectedEvents =
          name === "invalid_payment"
            ? ["verify"]
            : name === "upstream_failure"
              ? ["verify", "upstream"]
              : ["verify", "upstream", "settle"];
        const expectedStatus =
          name === "success" ? 200 : name === "upstream_failure" ? 503 : 402;
        ok =
          status === expectedStatus &&
          JSON.stringify(events) === JSON.stringify(expectedEvents);
        if (name === "success") {
          const receipt = response.headers.get("payment-response");
          ok &&=
            body ===
              JSON.stringify({ result: "synthetic-protected-content" }) &&
            !response.headers.has("idempotent-replayed") &&
            matchesSimulatedSettlement(receipt) &&
            hasNoStore(response.headers.get("cache-control"));
        } else {
          ok &&= !body.includes("synthetic-protected-content");
          if (name === "settlement_refused") {
            ok &&= matchesRefusedSettlement(
              response.headers.get("payment-response"),
              config.chain.network,
              payer,
            );
          } else {
            ok &&= !response.headers.has("payment-response");
          }
        }
        if (
          name === "success" ||
          name === "upstream_failure" ||
          name === "settlement_refused"
        ) {
          const before = [...events];
          recovered = true;
          const statuses = [status];
          const checkRetry = async () => {
            const retry = await request(paidHeaders);
            statuses.push(retry.status);
            const retryBody = await retry.text();
            if (name === "settlement_refused") {
              return (
                retry.status === 402 &&
                !retryBody.includes("synthetic-protected-content") &&
                !retry.headers.has("payment-response") &&
                !retry.headers.has("idempotent-replayed") &&
                JSON.stringify(events) === JSON.stringify(before)
              );
            }

            const receipt = retry.headers.get("payment-response");
            const delivered =
              retry.status === 200 &&
              retryBody ===
                JSON.stringify({ result: "synthetic-protected-content" }) &&
              !!receipt &&
              hasNoStore(retry.headers.get("cache-control"));
            if (name === "success") {
              return (
                delivered &&
                retry.headers.get("idempotent-replayed") === "true" &&
                receipt === response.headers.get("payment-response") &&
                JSON.stringify(events) === JSON.stringify(before)
              );
            }

            const recoveredUpstream =
              delivered &&
              matchesSimulatedSettlement(receipt) &&
              !retry.headers.has("idempotent-replayed") &&
              JSON.stringify(events) ===
                JSON.stringify([...before, "verify", "upstream", "settle"]);
            const afterRecovery = [...events];
            const replay = await request(paidHeaders);
            statuses.push(replay.status);
            const replayBody = await replay.text();
            return (
              recoveredUpstream &&
              replay.status === 200 &&
              hasNoStore(replay.headers.get("cache-control")) &&
              replay.headers.get("idempotent-replayed") === "true" &&
              replay.headers.get("payment-response") === receipt &&
              replayBody === retryBody &&
              JSON.stringify(events) === JSON.stringify(afterRecovery)
            );
          };
          // Retain observed statuses and events without exposing transport errors.
          const retryOk = await checkRetry().catch(() => false);
          const sequenceOk = status === expectedStatus && retryOk;
          retries.push({
            name:
              name === "success"
                ? "cached_success"
                : name === "upstream_failure"
                  ? "upstream_recovery"
                  : "refused_nonce",
            ok: sequenceOk,
            statuses,
            events: [...events],
          });
          ok &&= sequenceOk;
          // Preserve the initial attempt's trace in the original scenario report.
          events.splice(0, events.length, ...before);
        }
      }
    } catch {
      ok = false;
    } finally {
      if (server) {
        try {
          await server.stop(true);
        } catch {
          // Cleanup is its own signal. A server that refuses to stop is a real
          // problem, but it does not invalidate the HTTP outcome and call order
          // that were already observed. Do not leak the raw error into a report
          // that is intentionally safe to print.
          cleanupFailures.push(name);
        }
      }
    }
    results.push({
      name,
      ok,
      ...(status === undefined ? {} : { status }),
      events,
    });
  }
  return {
    ok:
      results.every((r) => r.ok) &&
      retries.length === 3 &&
      retries.every((r) => r.ok) &&
      cleanupFailures.length === 0,
    retries,
    cleanupFailures,
    scope: "simulated-delivery-only",
    scenarios: results,
  };
}

/** Human-readable report. Cleanup failures must be visible next to verdicts. */
export function formatDeliveryReport(report: DeliveryAcceptanceReport): string {
  return [
    "SIMULATED delivery only; no real signature verification or on-chain settlement.",
    ...report.cleanupFailures.map(
      (name) => `FAIL cleanup ${name}: server.stop(true) failed`,
    ),
    ...report.retries.map(
      (r) => `${r.ok ? "PASS" : "FAIL"} ${r.name}: ${r.statuses.join(" -> ")}`,
    ),
    ...report.scenarios.map(
      (s) =>
        `${s.ok ? "PASS" : "FAIL"} ${s.name}: ${s.events.join(" -> ") || "no payment calls"}`,
    ),
  ].join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const usage = "Usage: bun dist/delivery-acceptance.js [--json | --help | -h]";
  if (
    args.some((arg) => arg !== "--json" && arg !== "--help" && arg !== "-h")
  ) {
    console.error(usage);
    process.exitCode = 1;
  } else if (args.includes("--help") || args.includes("-h")) {
    console.log(
      `${usage}\nRun simulated payment delivery and retry checks.\n--json  Print the scenario results as JSON.`,
    );
  } else {
    const report = await runDeliveryAcceptance();
    console.log(
      args.includes("--json")
        ? JSON.stringify(report)
        : formatDeliveryReport(report),
    );
    process.exitCode = report.ok ? 0 : 1;
  }
}
