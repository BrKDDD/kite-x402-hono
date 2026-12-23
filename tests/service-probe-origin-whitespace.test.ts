import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";

test("embedded tabs and line breaks cannot silently change the probe hostname", async () => {
  const requested: string[] = [];
  const transport = async (url: string) => {
    requested.push(url);
    return new Response(null, { status: 404 });
  };

  for (const separator of ["\n", "\r", "\r\n", "\t"]) {
    const origin = `https://gate${separator}way.example`;
    // Demonstrate why checking only the parsed hostname loses the input error.
    expect(new URL(origin).hostname).toBe("gateway.example");
    await expect(
      probeService({ origin, expectedNetwork: "testnet" }, transport),
    ).rejects.toThrow("Supply a valid service HTTP(S) origin.");
    expect(requested).toEqual([]);
  }
});

test("surrounding whitespace preserves the intended diagnostic origin", async () => {
  const requested: string[] = [];
  const report = await probeService(
    {
      origin: "\t https://gateway.example/ \r\n",
      expectedNetwork: "testnet",
    },
    async (url) => {
      requested.push(url);
      return new Response(null, { status: 404 });
    },
  );

  expect(requested).toEqual([
    "https://gateway.example/healthz",
    "https://gateway.example/readyz",
    "https://gateway.example/.well-known/x402",
  ]);
  expect(report.checks.map((check) => check.code)).toEqual([
    "http_error",
    "http_error",
    "http_error",
  ]);
});
