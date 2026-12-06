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

test("a refresh started during a cache hit renews TTL at completion", async () => {
  let elapsed = 0;
  let requests = 0;
  const clock = spyOn(performance, "now").mockImplementation(() => elapsed);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      elapsed += 200;
      return new Response(null, { status: requests === 1 ? 200 : 503 });
    },
  });
  try {
    const probe = new ReadinessProbe({ cacheTtlMs: 100 }).addTarget({
      name: "service",
      url: server.url.href,
    });
    await probe.check();
    elapsed = 299;
    const [hit, refresh, joined] = await Promise.all([
      probe.check(),
      probe.check(true),
      probe.check(),
    ]);
    expect(hit.status).toBe("UP");
    expect(refresh.status).toBe("DOWN");
    expect(joined).toEqual(refresh);
    refresh.targets.service!.healthy = true;
    expect(joined.targets.service!.healthy).toBe(false);
    elapsed = 598;
    expect((await probe.check()).targets.service!.healthy).toBe(false);
    expect(requests).toBe(2);
    elapsed = 599;
    expect((await probe.check()).cached).toBe(false);
    expect(requests).toBe(3);
  } finally {
    clock.mockRestore();
    await server.stop(true);
  }
});
