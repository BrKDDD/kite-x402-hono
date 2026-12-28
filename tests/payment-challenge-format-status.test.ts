import { expect, test } from "bun:test";
import {
  formatPaymentChallenge,
  type PaymentChallengeReport,
} from "../src/index.js";

const base: PaymentChallengeReport = {
  ok: true,
  scope: "unpaid-challenge-only",
  code: "ok",
  alternatives: [{ index: 0, code: "ok" }],
  matchedIndex: 0,
};

test("challenge formatter observes report.status once for presence and text", () => {
  let reads = 0;
  const report: PaymentChallengeReport = {
    ...base,
    get status(): number {
      return ++reads === 1 ? 402 : 200;
    },
  };
  const text = formatPaymentChallenge(report);
  expect(reads).toBe(1);
  expect(text).toContain("Result: ok (HTTP 402)");
  expect(text).not.toContain("HTTP 200");
});

test("challenge formatter does not reread a status accessor that throws after one observation", () => {
  let reads = 0;
  const report: PaymentChallengeReport = {
    ...base,
    get status() {
      if (++reads === 1) return 402;
      throw new Error("SECRET status failure");
    },
  };
  const text = formatPaymentChallenge(report);
  expect(reads).toBe(1);
  expect(text).toContain("Result: ok (HTTP 402)");
  expect(text).not.toContain("SECRET");
});
