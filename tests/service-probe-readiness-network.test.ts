import { expect, test } from "bun:test";
import { formatServiceProbe, probeService } from "../src/service-probe.js";

async function probeReadiness(network?: string) {
  return probeService(
    { origin: "https://gateway.example", expectedNetwork: "testnet" },
    async (url) => {
      if (new URL(url).pathname !== "/readyz")
        return new Response(null, { status: 404 });
      return Response.json(
        {
          ok: false,
          error: "network_not_offered",
          ...(network === undefined ? {} : { network }),
        },
        { status: 503 },
      );
    },
  );
}

test("readiness refusal for another Kite network reports a network mismatch", async () => {
  const report = await probeReadiness("eip155:2366");
  expect(report.ok).toBe(false);
  expect(report.expectedNetwork).toBe("eip155:2368");
  expect(report.checks[1]).toEqual({
    path: "/readyz",
    ok: false,
    code: "network_mismatch",
    status: 503,
  });
  expect(formatServiceProbe(report)).toContain(
    "FAIL /readyz: network_mismatch (HTTP 503)",
  );
  expect(JSON.stringify(report)).not.toContain("eip155:2366");
});

test("matching and omitted readiness networks retain the refusal diagnostic", async () => {
  for (const network of ["eip155:2368", undefined]) {
    const report = await probeReadiness(network);
    expect(report.checks[1]).toEqual({
      path: "/readyz",
      ok: false,
      code: "network_not_offered",
      status: 503,
    });
  }
});
