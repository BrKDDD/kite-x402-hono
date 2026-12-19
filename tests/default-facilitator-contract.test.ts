import { expect, test } from "bun:test";
import { createApp } from "../src/index.js";
import { PAYER, signature, supported, testConfig } from "./helpers.js";

/** 使用默认HTTPFacilitatorClient，只有HTTP传输是替身，不绕过其Schema解析。 */
async function exercise(verifyValue: unknown, settleValue: unknown) {
  const original = globalThis.fetch;
  const events: string[] = [];
  const config = testConfig({
    FACILITATOR_URL: "https://facilitator.example/v2",
  });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      if (url.origin !== "https://facilitator.example")
        throw new Error("Unexpected fixture network target");
      if (url.pathname === "/v2/supported") return Response.json(supported);
      if (url.pathname === "/v2/verify") {
        events.push("verify");
        return Response.json({
          isValid: verifyValue,
          payer: PAYER,
          ...(verifyValue === false
            ? { invalidReason: "fixture_invalid" }
            : {}),
        });
      }
      if (url.pathname === "/v2/settle") {
        events.push("settle");
        return Response.json({
          success: settleValue,
          payer: PAYER,
          network: config.chain.network,
          transaction: settleValue === true ? "0xsynthetic-not-on-chain" : "",
          ...(settleValue === false ? { errorReason: "fixture_refused" } : {}),
        });
      }
      throw new Error("Unexpected fixture facilitator operation");
    },
    { preconnect: original.preconnect },
  );
  try {
    // 不传options.facilitator，确保真实SDK的HTTP成功响应Schema实际运行。
    const app = createApp(config, {
      fetchUpstream: async () => {
        events.push("upstream");
        return Response.json({ result: "protected-fixture-result" });
      },
    });
    const payment = await signature(app);
    const response = await app.request("/v1/echo", {
      headers: { "payment-signature": payment },
    });
    const receipt = response.headers.get("payment-response");
    return {
      status: response.status,
      body: await response.text(),
      receipt: receipt
        ? JSON.parse(Buffer.from(receipt, "base64").toString())
        : null,
      events,
    };
  } finally {
    globalThis.fetch = original;
  }
}

test("default HTTP facilitator rejects truthy nonboolean verification before upstream execution", async () => {
  for (const value of [null, "false", "true", 0, 1, {}, [], undefined]) {
    const observation = await exercise(value, true);
    expect(observation.status).toBeGreaterThanOrEqual(400);
    expect(observation.body).not.toContain("protected-fixture-result");
    expect(observation.events).toEqual(["verify"]);
    expect(observation.receipt?.success).not.toBe(true);
  }
});

test("default HTTP facilitator withholds data for malformed settlement success metadata", async () => {
  for (const value of [null, "false", "true", 0, 1, {}, [], undefined]) {
    const observation = await exercise(true, value);
    expect(observation.status).toBeGreaterThanOrEqual(400);
    expect(observation.body).not.toContain("protected-fixture-result");
    expect(observation.events).toEqual(["verify", "upstream", "settle"]);
    expect(observation.receipt?.success).not.toBe(true);
  }
});

test("valid boolean verification and settlement keep success and refusal ordering", async () => {
  const valid = await exercise(true, true);
  expect(valid.status).toBe(200);
  expect(valid.body).toContain("protected-fixture-result");
  expect(valid.receipt.success).toBe(true);
  expect(valid.events).toEqual(["verify", "upstream", "settle"]);
  const invalid = await exercise(false, true);
  expect(invalid.status).toBe(402);
  expect(invalid.events).toEqual(["verify"]);
  const refused = await exercise(true, false);
  expect(refused.status).toBe(402);
  expect(refused.body).not.toContain("protected-fixture-result");
  expect(refused.events).toEqual(["verify", "upstream", "settle"]);
});
