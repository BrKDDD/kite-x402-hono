import { expect, test } from "bun:test";
import {
  formatAcceptanceEvidence,
  type AcceptanceEvidence,
} from "../src/acceptance-report.js";

function baseEvidence(): AcceptanceEvidence {
  return {
    schemaVersion: 2,
    scope: "local-simulation-only",
    ok: true,
    suites: { diagnostics: true, delivery: true },
    checks: [],
  };
}

test("acceptance formatter observes report.ok once for verdict and troubleshooting", () => {
  let reads = 0;
  const report: AcceptanceEvidence = {
    ...baseEvidence(),
    get ok(): boolean {
      return ++reads === 1;
    },
  };
  const text = formatAcceptanceEvidence(report);
  expect(text).toContain("Result: PASS");
  expect(text).toContain("Diagnostics suite: PASS");
  expect(text).not.toContain("Troubleshooting:");
  expect(reads).toBe(1);
});

test("acceptance formatter observes report.suites once for both suite lines", () => {
  let reads = 0;
  const report: AcceptanceEvidence = {
    ...baseEvidence(),
    get suites() {
      return ++reads === 1
        ? { diagnostics: true, delivery: true }
        : { diagnostics: false, delivery: false };
    },
  };
  const text = formatAcceptanceEvidence(report);
  expect(text).toContain("Diagnostics suite: PASS");
  expect(text).toContain("Delivery suite: PASS");
  expect(reads).toBe(1);
});

test("acceptance formatter does not reread a throwing ok accessor", () => {
  let reads = 0;
  const report: AcceptanceEvidence = {
    ...baseEvidence(),
    get ok(): boolean {
      if (++reads === 1) return true;
      throw new Error("SECRET ok failure");
    },
  };
  const text = formatAcceptanceEvidence(report);
  expect(text).toContain("Result: PASS");
  expect(reads).toBe(1);
});
