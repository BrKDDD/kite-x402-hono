import { expect, test } from "bun:test";
import { formatServiceProbe, type ServiceProbeReport } from "../src/index.js";

function reportWithStatus(status: () => number): ServiceProbeReport {
  return {
    ok: true,
    scope: "gateway-diagnostics-only",
    expectedNetwork: "eip155:2368",
    checks: [
      {
        path: "/healthz",
        ok: true,
        code: "ok",
        get status(): number {
          return status();
        },
      },
    ],
  };
}

test("service probe formatter observes each check status once", () => {
  let reads = 0;
  const text = formatServiceProbe(
    reportWithStatus(() => (++reads === 1 ? 200 : 500)),
  );
  expect(text).toContain("PASS /healthz: ok (HTTP 200)");
  expect(text).not.toContain("HTTP 500");
  expect(reads).toBe(1);
});

test("service probe formatter does not reread a throwing status accessor", () => {
  let reads = 0;
  const text = formatServiceProbe(
    reportWithStatus(() => {
      if (++reads === 1) return 200;
      throw new Error("SECRET status failure");
    }),
  );
  expect(text).toContain("PASS /healthz: ok (HTTP 200)");
  expect(reads).toBe(1);
});
