import { expect, spyOn, test } from "bun:test";
import * as preflight from "../src/config-preflight.js";
import { runLocalAcceptance } from "../src/local-acceptance.js";

test.each([
  ["network", "eip155:2366"],
  ["asset", "USDC.e"],
  ["priceAtomic", "1000"],
] as const)(
  "local acceptance detects an incorrect preflight %s despite a successful verdict",
  async (field, value) => {
    const original = preflight.checkConfig;
    let changed = false;
    const mock = spyOn(preflight, "checkConfig").mockImplementation((env) => {
      const report = original(env);
      if (!report.ok || !report.summary) return report;
      changed = true;
      return {
        ...report,
        summary: { ...report.summary, [field]: value },
      };
    });
    try {
      const report = await runLocalAcceptance();
      expect(changed).toBe(true);
      expect(report.ok).toBe(false);
      expect(report.checks.filter((check) => !check.ok)).toEqual([
        { name: "valid_configuration", ok: false },
      ]);
      expect(report.checks).toHaveLength(13);
      expect(report.paymentCalls).toEqual({
        verify: 0,
        upstream: 0,
        settle: 0,
      });
    } finally {
      mock.mockRestore();
    }
  },
);
