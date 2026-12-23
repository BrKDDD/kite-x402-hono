import { describe, expect, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

type SnapshotExpectation = {
  status: string;
  cached: boolean;
  timestamp?: number;
};

function expectSnapshot(
  snapshot: { status: string; cached: boolean; timestamp: number },
  expected: SnapshotExpectation,
): void {
  expect(snapshot.status).toBe(expected.status);
  expect(snapshot.cached).toBe(expected.cached);
  if (expected.timestamp !== undefined) {
    expect(snapshot.timestamp).toBe(expected.timestamp);
  }
}

describe("readiness-probe", () => {
  test("returns UP when no targets configured", async () => {
    const probe = new ReadinessProbe();
    const snapshot = await probe.check();
    expectSnapshot(snapshot, { status: "UP", cached: false });
  });

  test("probes targets and caches subsequent calls within TTL", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    try {
      const probe = new ReadinessProbe({ cacheTtlMs: 500 });
      probe.addTarget({ name: "mock-target", url: server.url.href });

      const snap1 = await probe.check();
      expectSnapshot(snap1, { status: "UP", cached: false });
      expect(snap1.targets["mock-target"]).toBeDefined();

      const snap2 = await probe.check();
      expectSnapshot(snap2, {
        status: "UP",
        cached: true,
        timestamp: snap1.timestamp,
      });

      // Force probe bypasses cache
      const snap3 = await probe.check(true);
      expectSnapshot(snap3, { status: "UP", cached: false });
    } finally {
      await server.stop(true);
    }
  });

  test("a cache hit cannot satisfy a concurrent forced refresh", async () => {
    let status = 200;
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        requests++;
        return new Response(null, { status });
      },
    });
    try {
      const probe = new ReadinessProbe({ cacheTtlMs: 60000 }).addTarget({
        name: "upstream",
        url: server.url.href,
      });
      expectSnapshot(await probe.check(), { status: "UP", cached: false });
      status = 503;
      const [cached, forced, joined] = await Promise.all([
        probe.check(),
        probe.check(true),
        probe.check(),
      ]);
      expect(cached).toMatchObject({ cached: true, status: "UP" });
      expect(forced).toMatchObject({ cached: false, status: "DOWN" });
      expect(joined).toEqual(forced);
      expect(requests).toBe(2);
      expect(await probe.check()).toMatchObject({
        cached: true,
        status: "DOWN",
      });
    } finally {
      await server.stop(true);
    }
  });

  test("handles unreachable target gracefully and reports DOWN/DEGRADED", async () => {
    const probe = new ReadinessProbe({ timeoutMs: 50 });
    probe.addTarget({
      name: "dead-target",
      url: "http://127.0.0.1:54321/nonexistent",
    });

    const snap = await probe.check();
    expectSnapshot(snap, { status: "DOWN", cached: false });
    expect(snap.targets["dead-target"]?.healthy).toBe(false);
  });
});
