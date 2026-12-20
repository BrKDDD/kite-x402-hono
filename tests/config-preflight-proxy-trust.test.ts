import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  checkConfig,
  createApp,
  formatConfigPreflight,
  loadConfig,
} from "../src/index.js";

const valid = {
  PAY_TO: "0x1234567890123456789012345678901234567890",
  UPSTREAM_URL: "http://localhost:8081",
  KITE_NETWORK: "testnet",
};
const cidrs = "192.0.2.0/24,2001:db8::/32";

test("proxy_preflight_warns_when_disabled_trust_ignores_valid_cidrs", () => {
  const env = {
    ...valid,
    TRUST_PROXY_HEADERS: "false",
    TRUSTED_PROXY_CIDRS: cidrs,
  };
  const before = { ...env };
  expect(loadConfig(env)).toMatchObject({
    trustProxyHeaders: false,
    trustedProxyCidrs: ["192.0.2.0/24", "2001:db8::/32"],
  });
  const report = checkConfig(env);
  expect(report.ok).toBe(true);
  expect(report.errors).toEqual([]);
  expect(report.warnings.map((warning) => warning.field)).toEqual([
    "TRUSTED_PROXY_CIDRS",
  ]);
  const text = formatConfigPreflight(report);
  expect(text).toContain("ignored");
  expect(text).toContain("TRUST_PROXY_HEADERS");
  expect(JSON.stringify(report)).not.toContain("192.0.2.");
  expect(text).not.toContain("2001:db8");
  expect(env).toEqual(before);
});

test("proxy_preflight_warns_when_default_trust_ignores_configured_cidrs", () => {
  // 未配置开关时仍使用socket身份，CIDR列表本身不会启用转发头。
  for (const disabled of [undefined, "", " false "]) {
    const env = {
      ...valid,
      TRUST_PROXY_HEADERS: disabled,
      TRUSTED_PROXY_CIDRS: " 192.0.2.0/24, ,2001:db8::/32 ",
    };
    expect(loadConfig(env).trustProxyHeaders).toBe(false);
    const report = checkConfig(env);
    expect(report.ok).toBe(true);
    expect(report.warnings.map((warning) => warning.field)).toEqual([
      "TRUSTED_PROXY_CIDRS",
    ]);
  }
});

test.each(["TRUE", "yes", "0", "unexpected-proxy-switch"])(
  "preflight warns when an unsupported proxy trust switch falls back",
  (setting) => {
    const env = { ...valid, TRUST_PROXY_HEADERS: setting };
    expect(loadConfig(env).trustProxyHeaders).toBe(false);
    const report = checkConfig(env);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings.map((warning) => warning.field)).toEqual([
      "TRUST_PROXY_HEADERS",
    ]);
    expect(formatConfigPreflight(report)).toContain("trust disabled");
    expect(report.warnings[0]!.message).not.toContain(setting);
  },
);

test.each([undefined, "  ", " false "])(
  "default and explicitly disabled proxy trust are quiet without a CIDR list",
  (setting) => {
    expect(
      checkConfig({ ...valid, TRUST_PROXY_HEADERS: setting }).warnings,
    ).toEqual([]);
  },
);

test("proxy_preflight_keeps_enabled_restricted_trust_and_empty_lists_quiet", () => {
  const enabled = checkConfig({
    ...valid,
    TRUST_PROXY_HEADERS: "true",
    TRUSTED_PROXY_CIDRS: cidrs,
  });
  expect(enabled.ok).toBe(true);
  expect(enabled.warnings).toEqual([]);
  for (const empty of [undefined, "", " , , "]) {
    const report = checkConfig({
      ...valid,
      TRUST_PROXY_HEADERS: "false",
      TRUSTED_PROXY_CIDRS: empty,
    });
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
  }
});

test("proxy_preflight_preserves_the_existing_unrestricted_trust_warning", () => {
  const report = checkConfig({ ...valid, TRUST_PROXY_HEADERS: "true" });
  expect(report.ok).toBe(true);
  expect(report.errors).toEqual([]);
  expect(report.warnings.map((warning) => warning.field)).toEqual([
    "TRUST_PROXY_HEADERS",
  ]);
  expect(formatConfigPreflight(report)).toContain(
    "without peer CIDR restrictions",
  );
});

test("proxy_preflight_reports_ignored_cidrs_with_other_operational_warnings", () => {
  const report = checkConfig({
    ...valid,
    KITE_NETWORK: "",
    TRUSTED_PROXY_CIDRS: cidrs,
    RATE_LIMIT_BURST: "20",
    MAINTENANCE_MODE: "true",
  });
  expect(report.ok).toBe(true);
  expect(report.errors).toEqual([]);
  expect(report.warnings.map((warning) => warning.field)).toEqual([
    "KITE_NETWORK",
    "TRUSTED_PROXY_CIDRS",
    "RATE_LIMIT_BURST",
    "MAINTENANCE_MODE",
  ]);
});

test("proxy_preflight_keeps_invalid_cidr_errors_redacted_before_warnings", () => {
  const report = checkConfig({
    ...valid,
    TRUST_PROXY_HEADERS: "false",
    TRUSTED_PROXY_CIDRS: "private-invalid-proxy-rule",
  });
  expect(report.ok).toBe(false);
  expect(report.errors.map((error) => error.field)).toEqual([
    "TRUSTED_PROXY_CIDRS",
  ]);
  expect(report.warnings).toEqual([]);
  expect(report.summary).toBeUndefined();
  expect(JSON.stringify(report)).not.toContain("private-invalid-proxy-rule");
});

test("proxy_preflight_does_not_change_the_gateways_socket_or_forwarded_policy", async () => {
  for (const enabled of [false, true]) {
    const env = {
      ...valid,
      TRUST_PROXY_HEADERS: String(enabled),
      TRUSTED_PROXY_CIDRS: "192.0.2.0/24",
      FIREWALL_ALLOWLIST: "203.0.113.7",
      LOG_ENABLED: "false",
    };
    const config = loadConfig(env);
    const before = structuredClone(config);
    expect(checkConfig(env).ok).toBe(true);
    let supportedCalls = 0;
    const app = createApp(config, {
      facilitator: {
        getSupported: async () => {
          supportedCalls++;
          return {
            kinds: [
              {
                x402Version: 2,
                scheme: "exact",
                network: config.chain.network,
              },
            ],
            extensions: [],
            signers: {},
          };
        },
        verify: async () => {
          throw new Error("unpaid control must not verify");
        },
        settle: async () => {
          throw new Error("unpaid control must not settle");
        },
      },
      fetchUpstream: async () => {
        throw new Error("unpaid control must not forward");
      },
    });
    // 同一可信socket和转发声明，只有明确启用信任后才采用调用方地址。
    const response = await app.request(
      "http://gateway.example/v1/echo",
      { headers: { "x-forwarded-for": "203.0.113.7" } },
      { clientIp: "192.0.2.8" },
    );
    expect(response.status).toBe(enabled ? 402 : 403);
    expect(supportedCalls).toBe(enabled ? 1 : 0);
    expect(config).toEqual(before);
  }
});

test.each(["json", "text"] as const)(
  "proxy_preflight_cli_%s_prints_warnings_without_starting_or_failing",
  async (mode) => {
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("occupied"),
    });
    // 仅继承Windows进程启动必需项，避免宿主业务配置影响本夹具。
    const system: Record<string, string> = {};
    for (const name of [
      "PATH",
      "Path",
      "SystemRoot",
      "SYSTEMROOT",
      "WINDIR",
      "COMSPEC",
      "TEMP",
      "TMP",
    ]) {
      if (process.env[name]) system[name] = process.env[name];
    }
    try {
      const json = mode === "json";
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          cli,
          "--check-config",
          ...(json ? ["--json"] : []),
        ],
        {
          cwd: tmpdir(),
          env: {
            ...system,
            ...valid,
            PORT: String(server.port),
            FACILITATOR_URL: "http://127.0.0.1:1/v2",
            TRUST_PROXY_HEADERS: "false",
            TRUSTED_PROXY_CIDRS: cidrs,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const timer = setTimeout(() => child.kill(), 5000);
      try {
        const [stdout, stderr, exit] = await Promise.all([
          new Response(child.stdout as ReadableStream).text(),
          new Response(child.stderr as ReadableStream).text(),
          child.exited,
        ]);
        expect(exit).toBe(0);
        expect(stderr).toBe("");
        if (json) {
          const report = JSON.parse(stdout);
          expect(report.ok).toBe(true);
          expect(report.scope).toBe("configuration-only");
          expect(
            report.warnings.map((warning: { field: string }) => warning.field),
          ).toEqual(["TRUSTED_PROXY_CIDRS"]);
        } else {
          expect(stdout).toContain("WARNING TRUSTED_PROXY_CIDRS:");
          expect(stdout).toContain("ignored");
        }
        expect(stdout).not.toContain("192.0.2.");
        expect(stdout).not.toContain("2001:db8");
      } finally {
        clearTimeout(timer);
        child.kill();
      }
    } finally {
      server.stop(true);
    }
  },
);
