import { loadConfig, loadConfigFrom } from "./config.js";
import { parsePrice } from "./networks.js";

export interface ConfigDiagnostic {
  field: string;
  message: string;
}
export interface ConfigPreflightReport {
  ok: boolean;
  scope: "configuration-only";
  errors: ConfigDiagnostic[];
  warnings: ConfigDiagnostic[];
  summary?: { network: string; asset: string; priceAtomic: string };
}

// A valid isolated baseline lets each field reuse the startup validator without
// a different invalid field hiding it. Never used to start a server or pay.
const baseline = {
  PAY_TO: "0x0000000000000000000000000000000000000001",
  UPSTREAM_URL: "https://upstream.example",
};
const checks: Record<string, string> = {
  PAY_TO: "Set a nonzero 0x-prefixed, 40-hex-digit receiving address.",
  KITE_NETWORK:
    "Use mainnet, testnet, 2366, 2368, or the corresponding eip155 identifier.",
  PRICE_USD:
    "Use a positive decimal with at most six fractional digits (optional $ prefix).",
  UPSTREAM_URL:
    "Set an HTTPS origin without credentials, path, query or fragment; localhost HTTP is allowed.",
  FACILITATOR_URL:
    "Use an HTTPS URL without credentials, query or fragment; localhost HTTP is allowed. Keep the service API path.",
  UPSTREAM_AUTH_HEADER:
    "Use a valid non-reserved application authentication header name.",
  UPSTREAM_AUTH_VALUE:
    "Use a Latin-1 HTTP header value without CR, LF or NUL characters.",
  PORT: "Use an integer from 1 to 65535.",
  UPSTREAM_TIMEOUT_MS: "Use an integer from 1 to 120000 milliseconds.",
  MAX_BODY_BYTES: "Use an integer from 1 to 16777216 bytes.",
  MAX_CONCURRENT_REQUESTS: "Use an integer from 1 to 10000.",
  FACILITATOR_TIMEOUT_MS: "Use an integer from 1 to 300000 milliseconds.",
  SHUTDOWN_TIMEOUT_MS: "Use an integer from 1 to 60000 milliseconds.",
  CORS_ORIGIN: "Use * or an HTTP(S) origin accepted by startup configuration.",
  RATE_LIMIT_RPS: "Use an integer from 1 to 100000, or leave unset to disable.",
  RATE_LIMIT_BURST:
    "Use an integer from 1 to 100000, or leave unset for the default.",
  FIREWALL_ALLOWLIST: "Use comma-separated IPv4, IPv6 or valid CIDR rules.",
  FIREWALL_BLOCKLIST: "Use comma-separated IPv4, IPv6 or valid CIDR rules.",
  TRUSTED_PROXY_CIDRS:
    "Use comma-separated trusted proxy IP addresses or CIDR rules.",
};

/** Offline, read-only checks. Never returns raw configuration or exception text. */
export function checkConfig(
  env: Record<string, string | undefined> = process.env,
): ConfigPreflightReport {
  const report: ConfigPreflightReport = {
    ok: false,
    scope: "configuration-only",
    errors: [],
    warnings: [],
  };
  const observed = new Map<string, string | undefined>();
  const read = (field: string) => {
    if (!observed.has(field)) observed.set(field, env[field]);
    return observed.get(field);
  };
  for (const [field, message] of Object.entries(checks)) {
    try {
      loadConfig({ ...baseline, [field]: read(field) });
    } catch {
      report.errors.push({ field, message });
    }
  }
  if (report.errors.length) return report;
  try {
    // Final validation of the actual combination guards against interactions and
    // future startup rules not yet covered by the isolated diagnostic list.
    const config = loadConfigFrom(read);
    report.summary = {
      network: config.chain.network,
      asset: config.chain.symbol,
      priceAtomic: parsePrice(config.price, config.chain).amount,
    };
    if (!read("KITE_NETWORK")?.trim())
      report.warnings.push({
        field: "KITE_NETWORK",
        message:
          "Network is unset: startup defaults to Kite mainnet. Select testnet explicitly for development.",
      });
    if (config.authHeader !== "authorization" && !config.authValue)
      report.warnings.push({
        field: "UPSTREAM_AUTH_VALUE",
        message:
          "The gateway removes the caller's header named by UPSTREAM_AUTH_HEADER and sends no replacement credential. Set UPSTREAM_AUTH_VALUE if the upstream requires one.",
      });
    if (config.trustProxyHeaders && !config.trustedProxyCidrs?.length)
      report.warnings.push({
        field: "TRUST_PROXY_HEADERS",
        message:
          "Forwarded claims are trusted without peer CIDR restrictions; use an isolated ingress that replaces client headers.",
      });
    // CIDR列表不会启用转发头信任；提醒部署者该设置尚未参与身份解析。
    if (!config.trustProxyHeaders && config.trustedProxyCidrs?.length)
      report.warnings.push({
        field: "TRUSTED_PROXY_CIDRS",
        message:
          "Configured proxy CIDRs are ignored while TRUST_PROXY_HEADERS is disabled; the gateway uses the socket peer. Enable forwarded-header trust only behind an ingress that replaces client headers.",
      });
    const { rateLimitBurst, rateLimitRps } = config;
    if (rateLimitBurst !== undefined) {
      if (rateLimitRps === undefined)
        report.warnings.push({
          field: "RATE_LIMIT_BURST",
          message:
            "Burst is configured but RATE_LIMIT_RPS is unset; built-in rate limiting is disabled.",
        });
      else if (rateLimitBurst < rateLimitRps)
        report.warnings.push({
          field: "RATE_LIMIT_BURST",
          message:
            "Startup ignores a burst below RATE_LIMIT_RPS and uses the default burst. Set RATE_LIMIT_BURST at least as high as RATE_LIMIT_RPS to apply it.",
        });
    }
    if (config.maintenanceMode)
      report.warnings.push({
        field: "MAINTENANCE_MODE",
        message:
          "Maintenance mode is enabled: paid routes and readiness return 503.",
      });
    else {
      const setting = read("MAINTENANCE_MODE")?.trim().toLowerCase();
      if (setting && setting !== "false" && setting !== "0")
        report.warnings.push({
          field: "MAINTENANCE_MODE",
          message:
            "Unrecognized setting: startup leaves maintenance mode disabled. Use true or 1 to drain requests.",
        });
    }
    const logFormat = read("LOG_FORMAT")?.trim();
    if (logFormat && logFormat !== "json" && logFormat !== "dev")
      report.warnings.push({
        field: "LOG_FORMAT",
        message: "Use json or dev; startup uses json for unsupported values.",
      });
    const logEnabled = read("LOG_ENABLED")?.trim();
    if (logEnabled && logEnabled !== "true" && logEnabled !== "false")
      report.warnings.push({
        field: "LOG_ENABLED",
        message:
          "Use true or false; startup leaves access logging enabled for unsupported values.",
      });
    report.ok = true;
  } catch {
    report.errors.push({
      field: "CONFIG",
      message:
        "Combined configuration failed startup validation. Check the documented configuration contract.",
    });
  }
  return report;
}

export function formatConfigPreflight(report: ConfigPreflightReport): string {
  return [
    report.ok ? "Configuration check passed." : "Configuration check failed.",
    ...report.errors.map((e) => `ERROR ${e.field}: ${e.message}`),
    ...report.warnings.map((e) => `WARNING ${e.field}: ${e.message}`),
    ...(report.summary
      ? [
          `Kite network: ${report.summary.network}; asset: ${report.summary.asset}; atomic price: ${report.summary.priceAtomic}`,
        ]
      : []),
    "Offline configuration only; upstream reachability, wallet ownership, facilitator support and settlement are not verified.",
  ].join("\n");
}
