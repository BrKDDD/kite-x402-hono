import { expect, test } from "bun:test";
import {
  checkConfig,
  formatConfigPreflight,
  TokenBucketRateLimiter,
} from "../src/index.js";

const env = {
  PAY_TO: "0x1234567890123456789012345678901234567890",
  UPSTREAM_URL: "https://upstream.example",
  KITE_NETWORK: "testnet",
  RATE_LIMIT_RPS: "10",
};

test("valid preflight warns when startup replaces a lower configured burst", () => {
  const installedBurst = new TokenBucketRateLimiter({
    rps: 10,
    burst: 1,
  }).getBurst();
  expect(installedBurst).toBe(20);
  const report = checkConfig({ ...env, RATE_LIMIT_BURST: "1" });
  expect(report.ok).toBe(true);
  expect(report.warnings.map((warning) => warning.field)).toEqual([
    "RATE_LIMIT_BURST",
  ]);
  expect(formatConfigPreflight(report)).toContain("uses the default burst");
});

test.each([undefined, "10", "20"])(
  "preflight accepts applicable burst %s without a warning",
  (burst) => {
    const report = checkConfig({ ...env, RATE_LIMIT_BURST: burst });
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
  },
);
