import { expect, test } from "bun:test";
import { TrafficShaper } from "../src/traffic-shaper.js";

test("rejects non-finite defaultPriority in constructor", () => {
  for (const invalid of [NaN, Infinity, -Infinity]) {
    expect(
      () =>
        new TrafficShaper({
          maxConcurrency: 1,
          maxQueueDepth: 2,
          defaultPriority: invalid,
        }),
    ).toThrow(/Invalid queue limits/);
  }
});

test("accepts finite boundary defaultPriority values", async () => {
  for (const priority of [0, -1, Number.MIN_SAFE_INTEGER]) {
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: 2,
      defaultPriority: priority,
    });

    await expect(shaper.schedule(async () => "ok")).resolves.toBe("ok");
    expect(shaper.stats.active).toBe(0);
    expect(shaper.stats.queued).toBe(0);
  }
});

test("rejects non-finite per-call priorities without consuming capacity or breaking queue ordering", async () => {
  const shaper = new TrafficShaper({ maxConcurrency: 1, maxQueueDepth: 5 });

  for (const invalid of [NaN, Infinity, -Infinity]) {
    let executed = false;
    await expect(
      shaper.schedule(async () => {
        executed = true;
        return "bad";
      }, invalid),
    ).rejects.toThrow(/priority/i);
    expect(executed).toBe(false);
    expect(shaper.stats.active).toBe(0);
    expect(shaper.stats.queued).toBe(0);
  }

  let releaseFirst!: () => void;
  const firstDone = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const running = shaper.schedule(async () => {
    await firstDone;
    return "first";
  }, 1);

  await expect(
    shaper.schedule(async () => "invalid-queued", NaN),
  ).rejects.toThrow(/priority/i);
  expect(shaper.stats.queued).toBe(0);

  const order: number[] = [];
  const low = shaper.schedule(async () => {
    order.push(1);
  }, 1);
  const high = shaper.schedule(async () => {
    order.push(10);
  }, 10);

  releaseFirst();
  await Promise.all([running, low, high]);
  expect(order).toEqual([10, 1]);
});
