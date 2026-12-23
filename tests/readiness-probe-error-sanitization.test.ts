import { expect, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

const originalFetch = globalThis.fetch;

function mockFetch(
  handler: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>,
): typeof fetch {
  return Object.assign(handler, { preconnect: originalFetch.preconnect });
}

test("readiness transport errors do not expose URL components", async () => {
  const markers = [
    "synthetic-user",
    "synthetic-password",
    "synthetic-query",
    "synthetic-fragment",
  ];
  const url =
    "http://synthetic-user:synthetic-password@127.0.0.1/private" +
    "?token=synthetic-query#synthetic-fragment";
  let calls = 0;
  globalThis.fetch = mockFetch((input) => {
    calls++;
    throw new TypeError(`Request rejected for ${String(input)}`);
  });

  try {
    const probe = new ReadinessProbe({ cacheTtlMs: 60_000 }).addTarget({
      name: "private-target",
      url,
    });
    const snapshot = await probe.check();
    const target = snapshot.targets["private-target"];

    expect(calls).toBe(1);
    expect(snapshot.status).toBe("DOWN");
    expect(target).toMatchObject({
      name: "private-target",
      healthy: false,
      error: "Probe request failed",
    });
    const serialized = JSON.stringify(snapshot);
    for (const marker of markers) expect(serialized).not.toContain(marker);

    const cached = await probe.check();
    expect(cached.cached).toBe(true);
    expect(cached.targets["private-target"]?.error).toBe(
      "Probe request failed",
    );
    const cachedSerialized = JSON.stringify(cached);
    for (const marker of markers)
      expect(cachedSerialized).not.toContain(marker);
    expect(calls).toBe(1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness error projection does not inspect thrown error properties", async () => {
  let messageReads = 0;
  const error = new Error();
  Object.defineProperty(error, "message", {
    get() {
      messageReads++;
      throw new Error("message getter should not run");
    },
  });
  globalThis.fetch = mockFetch(() => {
    throw error;
  });

  try {
    const probe = new ReadinessProbe().addTarget({
      name: "throwing-target",
      url: "https://probe.example",
    });
    const snapshot = await probe.check();

    expect(snapshot.status).toBe("DOWN");
    expect(snapshot.targets["throwing-target"]).toMatchObject({
      name: "throwing-target",
      healthy: false,
      error: "Probe request failed",
    });
    expect(messageReads).toBe(0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
