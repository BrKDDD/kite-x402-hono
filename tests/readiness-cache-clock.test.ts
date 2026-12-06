import { expect, spyOn, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

test("readiness cache expires after elapsed time despite wall-clock rollback", async () => {
  let wall = 10_000;
  let elapsed = 0;
  const date = spyOn(Date, "now").mockImplementation(() => wall);
  const monotonic = spyOn(performance, "now").mockImplementation(() => elapsed);
  try {
    const probe = new ReadinessProbe({ cacheTtlMs: 100 });
    const first = await probe.check();
    wall = 1_000;
    elapsed = 99;
    expect((await probe.check()).cached).toBe(true);
    elapsed = 100;
    const refreshed = await probe.check();
    expect(refreshed.cached).toBe(false);
    expect(refreshed.timestamp).toBe(wall);
    expect(first.timestamp).toBe(10_000);
  } finally {
    date.mockRestore();
    monotonic.mockRestore();
  }
});

test("readiness cache TTL starts when the probe finishes", async () => {
  let wall = 10_000;
  let elapsed = 0;
  let calls = 0;
  const date = spyOn(Date, "now").mockImplementation(() => wall);
  const monotonic = spyOn(performance, "now").mockImplementation(() => elapsed);
  const server = Bun.serve({
    port: 0,
    fetch() {
      calls++;
      wall = 11_000;
      elapsed = 1_000;
      return new Response(null, { status: 200 });
    },
  });
  try {
    const probe = new ReadinessProbe({ cacheTtlMs: 100 });
    probe.addTarget({ name: "slow", url: server.url.href });
    await probe.check();
    elapsed = 1_099;
    expect((await probe.check()).cached).toBe(true);
    elapsed = 1_100;
    expect((await probe.check()).cached).toBe(false);
    expect(calls).toBe(2);
  } finally {
    await server.stop(true);
    date.mockRestore();
    monotonic.mockRestore();
  }
});
