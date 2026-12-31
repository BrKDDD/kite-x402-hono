import { describe, it, expect } from "bun:test";
import { TrafficShaper } from "../src/traffic-shaper.js";

describe("TrafficShaper", () => {
  it("executes immediately when concurrency capacity is available", async () => {
    const shaper = new TrafficShaper({ maxConcurrency: 2, maxQueueDepth: 5 });
    const result = await shaper.schedule(async () => "success");
    expect(result).toBe("success");
    expect(shaper.stats.active).toBe(0);
  });

  it("prioritizes higher priority requests in the queue", async () => {
    const shaper = new TrafficShaper({ maxConcurrency: 1, maxQueueDepth: 5 });
    const order: number[] = [];

    // Occupy slot
    const task1 = shaper.schedule(
      () => new Promise((resolve) => setTimeout(resolve, 50)),
    );

    // Queue low priority
    shaper.schedule(async () => {
      order.push(1);
    }, 1);

    // Queue high priority
    shaper.schedule(async () => {
      order.push(99);
    }, 99);

    await task1;
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(order[0]).toBe(99);
    expect(order[1]).toBe(1);
  });

  it("keeps FIFO ties at the front, middle and tail of the priority queue", async () => {
    const priorities = [0, -1.5, -1.5, undefined, 0, 10, 0.5, -2, 0.5, 20, 20];
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: priorities.length,
      queueTimeoutMs: 0,
    });
    const gate = Promise.withResolvers<void>();
    const running = shaper.schedule(() => gate.promise);
    const order: number[] = [];
    const queued = priorities.map((priority, index) =>
      shaper.schedule(async () => order.push(index), priority),
    );
    gate.resolve();
    await Promise.all([running, ...queued]);

    expect(order).toEqual([9, 10, 3, 5, 6, 8, 0, 4, 1, 2, 7]);
  });

  it("rejects when queue capacity is exceeded", async () => {
    const shaper = new TrafficShaper({ maxConcurrency: 1, maxQueueDepth: 1 });
    const gate = Promise.withResolvers<void>();
    const active = shaper.schedule(() => gate.promise);
    const queued = shaper.schedule(async () => "queued");
    const overflow = shaper.schedule(() => Promise.resolve());

    const rejected = expect(overflow).rejects.toThrow("overflow");
    gate.resolve();
    await Promise.all([active, queued, rejected]);

    expect(shaper.stats).toMatchObject({ active: 0, queued: 0 });
  });
});
