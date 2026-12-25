import { expect, spyOn, test } from "bun:test";
import { probeService } from "../src/service-probe.js";

const options = {
  origin: "https://gateway.example",
  expectedNetwork: "testnet",
  timeoutMs: 5000,
};

const healthy = {
  ok: true,
  network: "eip155:2368",
  asset: "pieUSD",
};

test("a synchronously delayed health response cannot beat its elapsed deadline", async () => {
  let now = 100;
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  const signals = new Map<string, AbortSignal>();
  try {
    const report = await probeService(options, async (url, init) => {
      const path = new URL(url).pathname;
      signals.set(path, init.signal!);
      // Model blocking work before fetch returns its already-resolved promise.
      // Later endpoints start with their own full timeout budget.
      if (path === "/healthz") now += options.timeoutMs + 1;
      return Response.json(healthy);
    });
    expect(report.checks[0]).toEqual({
      path: "/healthz",
      ok: false,
      code: "timeout",
      status: 200,
    });
    expect(signals.get("/healthz")?.aborted).toBe(true);
    expect(report.checks[1]).toEqual({
      path: "/readyz",
      ok: true,
      code: "ok",
      status: 200,
    });
    expect(signals.get("/readyz")?.aborted).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

test("the elapsed endpoint deadline includes reading the response body", async () => {
  let now = 100;
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  let bodyRead = false;
  try {
    const report = await probeService(options, async (url) => {
      if (new URL(url).pathname !== "/healthz")
        return new Response(null, { status: 404 });
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              bodyRead = true;
              now += options.timeoutMs;
              controller.enqueue(
                new TextEncoder().encode(JSON.stringify(healthy)),
              );
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
      );
    });
    expect(bodyRead).toBe(true);
    expect(report.checks[0]).toEqual({
      path: "/healthz",
      ok: false,
      code: "timeout",
      status: 200,
    });
  } finally {
    clock.mockRestore();
  }
});
