import { expect, test } from "bun:test";
import { checkConfig } from "../src/config-preflight.js";

const valid = {
  PAY_TO: "0x1234567890123456789012345678901234567890",
  UPSTREAM_URL: "http://localhost:8081",
  PRICE_USD: "0.001",
};

test("preflight summarizes the network it validated from a changing environment", () => {
  let reads = 0;
  const report = checkConfig({
    ...valid,
    get KITE_NETWORK() {
      return ["testnet", "mainnet"][reads++];
    },
  });

  expect(report.ok).toBe(true);
  expect(report.summary).toEqual({
    network: "eip155:2368",
    asset: "pieUSD",
    priceAtomic: "1000000000000000",
  });
  expect(report.warnings).toEqual([]);
  expect(reads).toBe(1);
});

test("preflight retains the default-network warning from the initial observation", () => {
  let reads = 0;
  const report = checkConfig({
    ...valid,
    get KITE_NETWORK() {
      return ++reads === 1 ? undefined : "testnet";
    },
  });

  expect(report.ok).toBe(true);
  expect(report.summary?.network).toBe("eip155:2366");
  expect(report.summary?.priceAtomic).toBe("1000");
  expect(report.warnings.map((warning) => warning.field)).toEqual([
    "KITE_NETWORK",
  ]);
  expect(reads).toBe(1);
});

test("preflight preserves field errors without reading unrelated getters", () => {
  let reads = 0;
  const report = checkConfig({
    ...valid,
    get KITE_NETWORK() {
      reads++;
      return "invalid";
    },
    get UNRELATED(): string {
      throw new Error("Unexpected environment access");
    },
  });

  expect(report.ok).toBe(false);
  expect(report.errors.map((error) => error.field)).toEqual(["KITE_NETWORK"]);
  expect(report.summary).toBeUndefined();
  expect(reads).toBe(1);
});

test("preflight retains the startup interpretation of a changing maintenance setting", () => {
  let maintenanceReads = 0;
  let descriptionReads = 0;
  const report = checkConfig({
    ...valid,
    KITE_NETWORK: "testnet",
    get MAINTENANCE_MODE() {
      return ++maintenanceReads === 1 ? "1" : "false";
    },
    get SERVICE_DESCRIPTION() {
      descriptionReads++;
      return "Local configuration test";
    },
  });

  expect(report.ok).toBe(true);
  expect(report.warnings).toEqual([
    {
      field: "MAINTENANCE_MODE",
      message:
        "Maintenance mode is enabled: paid routes and readiness return 503.",
    },
  ]);
  expect(maintenanceReads).toBe(1);
  expect(descriptionReads).toBe(1);
});
