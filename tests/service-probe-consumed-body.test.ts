import { expect, test } from "bun:test";
import { probeService } from "../src/service-probe.js";

const options = {
  origin: "https://gateway.example",
  expectedNetwork: "testnet",
};
const health = { ok: true, network: "eip155:2368", asset: "pieUSD" };

async function partiallyReadResponse(document: unknown, status: number) {
  const encoder = new TextEncoder();
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("invalid prefix"));
        controller.enqueue(encoder.encode(JSON.stringify(document)));
        controller.close();
      },
    }),
    { status },
  );
  const reader = response.body!.getReader();
  try {
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("invalid prefix");
  } finally {
    reader.releaseLock();
  }
  expect(response.bodyUsed).toBe(true);
  expect(response.body!.locked).toBe(false);
  return response;
}

test("a valid JSON suffix cannot establish a healthy endpoint", async () => {
  const partial = await partiallyReadResponse(health, 200);
  const report = await probeService(options, async (url) => {
    const path = new URL(url).pathname;
    if (path === "/healthz") return partial;
    if (path === "/readyz") return Response.json(health);
    return new Response(null, { status: 404 });
  });
  expect(report.checks[0]).toEqual({
    path: "/healthz",
    ok: false,
    code: "invalid_response",
    status: 200,
  });
  expect(report.checks[1]).toEqual({
    path: "/readyz",
    ok: true,
    code: "ok",
    status: 200,
  });
  expect(JSON.stringify(report)).not.toContain("invalid prefix");
});

test("a partially read 503 cannot establish a specific readiness reason", async () => {
  const partial = await partiallyReadResponse(
    { ok: false, error: "maintenance_mode" },
    503,
  );
  const report = await probeService(options, async (url) =>
    new URL(url).pathname === "/readyz"
      ? partial
      : new Response(null, { status: 404 }),
  );
  expect(report.checks[1]).toEqual({
    path: "/readyz",
    ok: false,
    code: "http_error",
    status: 503,
  });
});
