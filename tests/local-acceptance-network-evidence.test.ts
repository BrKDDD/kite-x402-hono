import { expect, spyOn, test } from "bun:test";
import { runLocalAcceptance } from "../src/local-acceptance.js";
import * as serviceProbe from "../src/service-probe.js";

const cases = [
  { name: "empty", paths: [], expected: false },
  { name: "incomplete", paths: ["/healthz", "/readyz"], expected: false },
  {
    name: "duplicate",
    paths: ["/healthz", "/readyz", "/readyz"],
    expected: false,
  },
  {
    name: "complete but reordered",
    paths: ["/.well-known/x402", "/healthz", "/readyz"],
    expected: true,
  },
  {
    name: "complete with extra endpoint",
    paths: ["/healthz", "/readyz", "/.well-known/x402", "/metrics"],
    expected: false,
  },
];

for (const { name, paths, expected } of cases) {
  test(`wrong-network acceptance checks ${name} endpoint evidence`, async () => {
    const original = serviceProbe.probeService;
    let intercepted = false;
    const mock = spyOn(serviceProbe, "probeService").mockImplementation(
      async (options, fetchFn) => {
        const report = await original(options, fetchFn);
        if (options.expectedNetwork !== "mainnet") return report;
        intercepted = true;
        return {
          ...report,
          checks: paths.map(
            (path) =>
              report.checks.find((check) => check.path === path) ?? {
                path,
                ok: true,
                code: "ok" as const,
                status: 200,
              },
          ),
        };
      },
    );
    try {
      const report = await runLocalAcceptance();
      expect(intercepted).toBe(true);
      expect(report.checks).toHaveLength(13);
      expect(report.checks).toContainEqual({
        name: "wrong_network_rejected",
        ok: expected,
      });
      expect(
        report.checks
          .filter((check) => check.name !== "wrong_network_rejected")
          .every((check) => check.ok),
      ).toBe(true);
      expect(report.ok).toBe(expected);
      expect(report.paymentCalls).toEqual({
        verify: 0,
        upstream: 0,
        settle: 0,
      });
    } finally {
      mock.mockRestore();
    }
  });
}
