import { describe, expect, test } from "bun:test";
import { checkPaymentChallenge } from "../src/index.js";
import { PAY_TO } from "./helpers.js";

const options = {
  url: "https://gateway.example/v1/echo",
  expectedNetwork: "testnet",
  expectedAmount: "1000000000000000",
  expectedPayTo: PAY_TO,
};

const inspectStatus = (status: number, method: "GET" | "POST" = "GET") =>
  checkPaymentChallenge(
    { ...options, method },
    async () => new Response(null, { status }),
  );

describe("unpaid challenge status classification", () => {
  test("HTTP 304 is a conditional response, not a redirect", async () => {
    const report = await inspectStatus(304);

    expect(report.ok).toBe(false);
    expect(report.code).toBe("not_payment_required");
    expect(report.status).toBe(304);
  });

  test("HTTP 304 classification does not depend on the selected method", async () => {
    const get = await inspectStatus(304, "GET");
    const post = await inspectStatus(304, "POST");

    expect(post.code).toBe(get.code);
    expect(post.code).not.toBe("redirect");
  });

  test("real redirects are still reported as redirects", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const report = await inspectStatus(status);
      expect(report.code).toBe("redirect");
      expect(report.status).toBe(status);
    }
  });
});
