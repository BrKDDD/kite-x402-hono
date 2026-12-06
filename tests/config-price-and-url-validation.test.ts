import { expect, test } from "bun:test";
import { loadConfig } from "../src/config.js";
import { checkConfig } from "../src/config-preflight.js";

const validEnv = {
  PAY_TO: "0x1234567890123456789012345678901234567890",
  UPSTREAM_URL: "https://upstream.example",
  KITE_NETWORK: "testnet",
};

test("rejects double-$ and space-after-$ PRICE_USD values while normalizing valid $ prices", () => {
  expect(loadConfig({ ...validEnv, PRICE_USD: "$0.001" }).price).toBe("0.001");

  for (const invalidPrice of ["$$0.001", "$ 0.001", "$ $0.001"]) {
    expect(() => loadConfig({ ...validEnv, PRICE_USD: invalidPrice })).toThrow(
      "PRICE_USD",
    );
    const preflight = checkConfig({ ...validEnv, PRICE_USD: invalidPrice });
    expect(preflight.ok).toBe(false);
    expect(preflight.errors.some((e) => e.field === "PRICE_USD")).toBe(true);
  }
});

test("rejects trailing bare ? and # in URL configuration", () => {
  for (const suffix of ["?", "#"]) {
    expect(() =>
      loadConfig({
        ...validEnv,
        FACILITATOR_URL: `https://facilitator.example/v2${suffix}`,
      }),
    ).toThrow("FACILITATOR_URL");
    expect(() =>
      loadConfig({
        ...validEnv,
        UPSTREAM_URL: `https://upstream.example${suffix}`,
      }),
    ).toThrow("UPSTREAM_URL");
    expect(() =>
      loadConfig({
        ...validEnv,
        CORS_ORIGIN: `https://app.example${suffix}`,
      }),
    ).toThrow("CORS_ORIGIN");
  }
});
