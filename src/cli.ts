#!/usr/bin/env bun
const args = process.argv.slice(2).flatMap((argument) => {
  if (!argument.startsWith("--timeout-ms=")) return [argument];
  const value = argument.slice("--timeout-ms=".length);
  return ["--timeout-ms", value.startsWith("--") ? "" : value];
});
const switches = new Set([
  "--help",
  "--version",
  "--check-config",
  "--json",
  "--fail-on-warning",
  "--check-price-consistency",
]);
const valueOptions = new Set([
  "--probe-service",
  "--probe-services-file",
  "--check-challenge",
  "--network",
  "--amount",
  "--pay-to",
  "--method",
  "--body-file",
  "--timeout-ms",
  "--output",
]);
const hasChallenge = args.includes("--check-challenge");
const hasBatchProbe = args.includes("--probe-services-file");
const hasProbe = args.includes("--probe-service") || hasBatchProbe;
const checkPriceConsistency = args.includes("--check-price-consistency");
const hasTimeout = args.includes("--timeout-ms");
const hasChallengeOption = [
  "--amount",
  "--pay-to",
  "--method",
  "--body-file",
].some((flag) => args.includes(flag));
let unsupportedArgument = false;
for (let index = 0; index < args.length; index++) {
  const argument = args[index]!;
  if (switches.has(argument)) continue;
  if (valueOptions.has(argument)) {
    // 缺值仍交给原模式诊断；正常选项值不能被误认为独立的位置参数。
    if (args[index + 1] !== undefined && !args[index + 1]!.startsWith("--"))
      index++;
    continue;
  }
  unsupportedArgument = true;
  break;
}

let outputPath: string | undefined;
let outputError: string | undefined;
if (!unsupportedArgument && args.includes("--output")) {
  try {
    if (
      args.includes("--help") ||
      args.includes("--version") ||
      (!hasProbe && !hasChallenge && !args.includes("--check-config"))
    )
      throw new Error(
        "--output requires --check-config, --probe-service, --probe-services-file or --check-challenge.",
      );
    const at = args.indexOf("--output");
    if (args.lastIndexOf("--output") !== at)
      throw new Error("--output must not be repeated.");
    const path = args[at + 1];
    if (!path || path.startsWith("--"))
      throw new Error("Supply a file path for --output.");
    const { checkDiagnosticOutput } = await import("./cli-output-file.js");
    await checkDiagnosticOutput(path);
    outputPath = path;
  } catch (error) {
    outputError =
      error instanceof Error
        ? error.message
        : "Could not prepare the --output file.";
  }
}

class DiagnosticOutputError extends Error {}

async function emitDiagnostic(content: string): Promise<void> {
  if (outputPath === undefined) {
    console.log(content);
    return;
  }
  try {
    const { writeDiagnosticOutput } = await import("./cli-output-file.js");
    await writeDiagnosticOutput(outputPath, content);
  } catch (error) {
    throw new DiagnosticOutputError(
      error instanceof Error
        ? error.message
        : "Could not write the --output file.",
    );
  }
}

function diagnosticTimeout(input: string | undefined): { timeoutMs?: number } {
  if (input === undefined) return {};
  const timeoutMs = Number(input);
  if (!/^\d+$/.test(input) || timeoutMs < 1 || timeoutMs > 300000)
    throw new Error(
      "--timeout-ms must be an integer in 1–300000 milliseconds.",
    );
  return { timeoutMs };
}

if (unsupportedArgument) {
  // 先拒绝拼错的离线命令，避免意外启动付费网关或发起诊断请求；不回显参数内容。
  const error = "Unsupported CLI argument. Use --help for supported options.";
  if (args.includes("--json"))
    console.log(JSON.stringify({ ok: false, error }));
  else console.error(error);
  process.exitCode = 1;
} else if (outputError !== undefined) {
  if (args.includes("--json"))
    console.log(JSON.stringify({ ok: false, error: outputError }));
  else console.error(outputError);
  process.exitCode = 1;
} else if (args.includes("--version")) {
  try {
    if (args.length !== 1) throw new Error("Use --version on its own.");
    const { version } = await Bun.file(
      new URL("../package.json", import.meta.url),
    ).json();
    if (typeof version !== "string" || !version)
      throw new Error("Package version is unavailable.");
    console.log(version);
  } catch {
    const error =
      args.length === 1
        ? "Package version is unavailable."
        : "Use --version on its own.";
    if (args.includes("--json"))
      console.log(JSON.stringify({ ok: false, error }));
    else console.error(error);
    process.exitCode = 1;
  }
} else if (process.argv.includes("--help")) {
  console.log(
    "Usage: kite-x402-hono [--check-config [--json]]\n--version: print the package version without starting the server\n--check-config: validate configuration offline without starting the server\n--fail-on-warning: exit 2 when a valid --check-config report has warnings\n--probe-service ORIGIN --network NETWORK: check public gateway diagnostics\n--probe-services-file PATH --network NETWORK: check up to 20 gateway origins from a UTF-8 file, one per line\n--check-price-consistency: compare advertised prices during --probe-service or --probe-services-file\n--check-challenge URL --network NETWORK --amount ATOMIC --pay-to ADDRESS [--method GET|POST] [--body-file PATH]: inspect an unpaid 402 challenge\n--body-file: UTF-8 JSON regular file, max 16384 bytes; requires explicit POST\n--timeout-ms MS: deadline for --probe-service, --probe-services-file or --check-challenge (1–300000; default 5000)\n--json: machine-readable diagnostic report\n--output PATH: save a diagnostic report to a new file; existing files are never overwritten\nRequired: PAY_TO, UPSTREAM_URL\nOptional: KITE_NETWORK, PRICE_USD, SERVICE_DESCRIPTION, PORT, FACILITATOR_URL, UPSTREAM_AUTH_HEADER, UPSTREAM_AUTH_VALUE, UPSTREAM_TIMEOUT_MS, MAX_BODY_BYTES, MAX_CONCURRENT_REQUESTS, FACILITATOR_TIMEOUT_MS, CORS_ORIGIN, SHUTDOWN_TIMEOUT_MS, MAINTENANCE_MODE, RATE_LIMIT_RPS, RATE_LIMIT_BURST, FIREWALL_ALLOWLIST, FIREWALL_BLOCKLIST, TRUST_PROXY_HEADERS, TRUSTED_PROXY_CIDRS, LOG_FORMAT, LOG_ENABLED\nPAY_TO and UPSTREAM_URL are required to start the gateway or pass --check-config. Run --check-config without them to report missing settings.\n--probe-service, --probe-services-file and --check-challenge need no merchant configuration. --check-challenge still requires --pay-to.\nSee README.md for configuration and examples.",
  );
} else if (checkPriceConsistency && !hasProbe) {
  const error =
    "--check-price-consistency requires --probe-service or --probe-services-file.";
  if (args.includes("--json"))
    console.log(JSON.stringify({ ok: false, error }));
  else console.error(error);
  process.exitCode = 1;
} else if (
  args.includes("--fail-on-warning") &&
  !args.includes("--check-config")
) {
  const error = "--fail-on-warning requires --check-config.";
  if (args.includes("--json"))
    console.log(JSON.stringify({ ok: false, error }));
  else console.error(error);
  process.exitCode = 1;
} else if (
  (!hasChallenge && hasChallengeOption) ||
  (!hasChallenge && !hasProbe && (hasTimeout || args.includes("--network")))
) {
  const error = hasChallengeOption
    ? "--amount, --pay-to, --method and --body-file require --check-challenge."
    : hasTimeout
      ? "--timeout-ms requires --probe-service, --probe-services-file or --check-challenge."
      : "--network requires --probe-service, --probe-services-file or --check-challenge.";
  if (args.includes("--json"))
    console.log(JSON.stringify({ ok: false, error }));
  else console.error(error);
  process.exitCode = 1;
} else if (hasBatchProbe) {
  try {
    if (
      args.includes("--probe-service") ||
      args.includes("--check-challenge") ||
      args.includes("--check-config")
    )
      throw new Error("Choose one diagnostic mode.");
    if (
      args.indexOf("--check-price-consistency") !==
      args.lastIndexOf("--check-price-consistency")
    )
      throw new Error("Service probe options must not be repeated.");
    const value = (flag: string) => {
      const at = args.indexOf(flag);
      if (at < 0) return undefined;
      if (args.lastIndexOf(flag) !== at)
        throw new Error("Service probe options must not be repeated.");
      const result = args[at + 1];
      if (!result || result.startsWith("--"))
        throw new Error("Supply a value for each service probe option.");
      return result;
    };
    const path = value("--probe-services-file");
    const expectedNetwork = value("--network");
    const timeout = diagnosticTimeout(value("--timeout-ms"));
    if (!path || !expectedNetwork)
      throw new Error(
        "Supply --probe-services-file PATH and --network mainnet|testnet.",
      );
    const { probeServicesFile, formatBatchProbe } = await import(
      "./service-probe-batch.js"
    );
    const report = await probeServicesFile(path, {
      expectedNetwork,
      checkPriceConsistency,
      ...timeout,
    });
    await emitDiagnostic(
      args.includes("--json")
        ? JSON.stringify(report)
        : formatBatchProbe(report),
    );
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Service probe failed.";
    if (process.argv.includes("--json"))
      console.log(JSON.stringify({ ok: false, error: message }));
    else console.error(message);
    process.exitCode = 1;
  }
} else if (hasChallenge) {
  try {
    if (args.includes("--check-config") || args.includes("--probe-service"))
      throw new Error("Choose one diagnostic mode.");
    const value = (flag: string) => {
      const at = args.indexOf(flag);
      if (at < 0) return undefined;
      if (args.lastIndexOf(flag) !== at)
        throw new Error("Challenge options must not be repeated.");
      const result = args[at + 1];
      if (!result || result.startsWith("--"))
        throw new Error("Supply a value for each challenge option.");
      return result;
    };
    const url = value("--check-challenge");
    const expectedNetwork = value("--network");
    const expectedAmount = value("--amount");
    const expectedPayTo = value("--pay-to");
    const method = value("--method") ?? "GET";
    const bodyFile = value("--body-file");
    const timeout = diagnosticTimeout(value("--timeout-ms"));
    if (method !== "GET" && method !== "POST")
      throw new Error("Challenge method must be GET or POST.");
    if (bodyFile !== undefined && method !== "POST")
      throw new Error("JSON body requires explicit POST.");
    if (!url || !expectedNetwork || !expectedAmount || !expectedPayTo)
      throw new Error(
        "Supply --check-challenge URL --network NETWORK --amount ATOMIC --pay-to ADDRESS.",
      );
    const { checkPaymentChallenge, formatPaymentChallenge } = await import(
      "./payment-challenge.js"
    );
    const jsonBody =
      bodyFile === undefined
        ? undefined
        : await (
            await import("./cli-body-file.js")
          ).readChallengeBodyFile(bodyFile);
    const report = await checkPaymentChallenge({
      url,
      method,
      ...(jsonBody === undefined ? {} : { jsonBody }),
      expectedNetwork,
      expectedAmount,
      expectedPayTo,
      ...timeout,
    });
    await emitDiagnostic(
      args.includes("--json")
        ? JSON.stringify(report)
        : formatPaymentChallenge(report),
    );
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Challenge check failed.";
    if (process.argv.includes("--json"))
      console.log(JSON.stringify({ ok: false, error: message }));
    else console.error(message);
    process.exitCode = 1;
  }
} else if (hasProbe) {
  try {
    if (process.argv.includes("--check-config"))
      throw new Error("Choose either --probe-service or --check-config.");
    if (
      args.indexOf("--check-price-consistency") !==
      args.lastIndexOf("--check-price-consistency")
    )
      throw new Error("Service probe options must not be repeated.");
    const value = (flag: string) => {
      const at = args.indexOf(flag);
      if (at < 0) return undefined;
      if (args.lastIndexOf(flag) !== at)
        throw new Error("Service probe options must not be repeated.");
      const result = args[at + 1];
      if (!result || result.startsWith("--"))
        throw new Error("Supply a value for each service probe option.");
      return result;
    };
    const origin = value("--probe-service");
    const expectedNetwork = value("--network");
    const timeout = diagnosticTimeout(value("--timeout-ms"));
    if (!origin || !expectedNetwork)
      throw new Error(
        "Supply --probe-service ORIGIN and --network mainnet|testnet.",
      );
    const { probeService, formatServiceProbe } = await import(
      "./service-probe.js"
    );
    const report = await probeService({
      origin,
      expectedNetwork,
      checkPriceConsistency,
      ...timeout,
    });
    await emitDiagnostic(
      args.includes("--json")
        ? JSON.stringify(report)
        : formatServiceProbe(report),
    );
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Service probe failed.";
    if (process.argv.includes("--json"))
      console.log(JSON.stringify({ ok: false, error: message }));
    else console.error(message);
    process.exitCode = 1;
  }
} else if (args.includes("--check-config")) {
  // 离线诊断只加载配置校验，避免初始化服务器依赖。
  try {
    const { checkConfig, formatConfigPreflight } = await import(
      "./config-preflight.js"
    );
    const report = checkConfig();
    await emitDiagnostic(
      args.includes("--json")
        ? JSON.stringify(report)
        : formatConfigPreflight(report),
    );
    process.exitCode = !report.ok
      ? 1
      : args.includes("--fail-on-warning") && report.warnings.length > 0
        ? 2
        : 0;
  } catch (cause) {
    const error =
      cause instanceof DiagnosticOutputError
        ? cause.message
        : "Configuration check could not be completed.";
    if (args.includes("--json"))
      console.log(JSON.stringify({ ok: false, error }));
    else console.error(error);
    process.exitCode = 1;
  }
} else if (args.includes("--json")) {
  console.log(
    JSON.stringify({
      ok: false,
      error:
        "--json requires --check-config, --probe-service, --probe-services-file or --check-challenge",
    }),
  );
  process.exitCode = 1;
} else {
  try {
    const { loadConfig } = await import("./config.js");
    const config = loadConfig();
    const { createApp } = await import("./app.js");
    const app = createApp(config);
    const server = Bun.serve({
      port: config.port,
      fetch: (request, server) =>
        app.fetch(request, {
          clientIp: server.requestIP(request)?.address ?? null,
        }),
      maxRequestBodySize: config.maxBodyBytes,
      idleTimeout: 0,
    });
    console.log(
      `Kite x402 Hono listening at ${server.url} (${config.chain.network})`,
    );
    let isShuttingDown = false;
    const shutdown = async (signal: string) => {
      if (isShuttingDown) return;
      isShuttingDown = true;
      console.log(`Received ${signal}, initiating graceful shutdown...`);
      const timeoutMs = config.shutdownTimeoutMs ?? 10000;
      const timer = setTimeout(() => {
        console.warn(
          "Graceful shutdown timeout exceeded, forcing connection close.",
        );
        void server.stop(true);
        process.exit(0);
      }, timeoutMs);
      timer.unref?.();
      try {
        await server.stop(false);
      } catch {
        console.error("Graceful shutdown failed, forcing connection close.");
        try {
          void server.stop(true);
        } finally {
          process.exit(1);
        }
      } finally {
        clearTimeout(timer);
      }
    };
    // Keep handling either signal so repeats reach the guard during the drain.
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Unable to start wrapper",
    );
    process.exitCode = 1;
  }
}
