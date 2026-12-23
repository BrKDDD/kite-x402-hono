/**
 * TrafficShaper queue-timeout bounds tests.
 *
 * These tests pin down two related contracts for `TrafficShaper.queueTimeoutMs`:
 * 1. Constructor validation: deadlines that cannot be safely represented by the
 *    runtime timer (above the 32-bit signed millisecond ceiling) must fail
 *    eagerly instead of being silently truncated.
 * 2. Runtime behavior: supported deadlines (including 0 and fractional values)
 *    must not reject queued work early, must still expire short timeouts and
 *    free capacity, and must be honored when a drain happens before the timer
 *    callback gets a turn.
 */
import { expect, spyOn, test } from "bun:test";
import { TrafficShaper } from "../src/traffic-shaper.js";

// Deadlines beyond the 32-bit signed timer range would be truncated by the
// runtime, so the constructor must reject them up front.
test("unsupported long queue deadlines fail before the runtime truncates them", () => {
  for (const queueTimeoutMs of [2147483648, Number.MAX_SAFE_INTEGER, 1e12])
    expect(
      () =>
        new TrafficShaper({
          maxConcurrency: 1,
          maxQueueDepth: 1,
          queueTimeoutMs,
        }),
    ).toThrow();
});

// Boundary values that the runtime can represent must be accepted and must not
// expire a queued task prematurely.
for (const queueTimeoutMs of [0, 2147483647]) {
  test(`supported deadline ${queueTimeoutMs} does not reject a queued task early`, async () => {
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: 1,
      queueTimeoutMs,
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const active = shaper.schedule(() => gate);
    let state = "pending";
    const queued = shaper.schedule(async () => "queued");
    const observed = queued.then(
      () => {
        state = "resolved";
      },
      () => {
        state = "rejected";
      },
    );
    try {
      await Bun.sleep(20);
      expect(state).toBe("pending");
      expect(shaper.stats.queued).toBe(1);
    } finally {
      // 无论断言结果如何都释放活动任务，让最大时长的 timer 也被清理。
      release();
      await active;
      await observed;
    }
    expect(await queued).toBe("queued");
    expect(shaper.stats).toMatchObject({ active: 0, queued: 0 });
  });
}

// A short timeout must still expire queued work and release the queue slot so a
// replacement task can run.
test("short queue expiry still frees capacity for a replacement task", async () => {
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    maxQueueDepth: 1,
    queueTimeoutMs: 10,
  });
  let release!: () => void;
  const active = shaper.schedule(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  let expiredRuns = 0;
  const expired = shaper.schedule(async () => {
    expiredRuns++;
  });
  try {
    await expect(expired).rejects.toThrow("queued timeout");
    expect(shaper.stats.queued).toBe(0);
    const replacement = shaper.schedule(async () => "recovered");
    release();
    await active;
    expect(await replacement).toBe("recovered");
    expect(expiredRuns).toBe(0);
    expect(shaper.stats).toMatchObject({ active: 0, queued: 0 });
  } finally {
    release();
    await active;
    await expired.catch(() => {});
  }
});

// Sub-millisecond deadlines are still valid inputs and must be accepted.
test("supported fractional queue milliseconds remain accepted", () => {
  expect(
    () =>
      new TrafficShaper({
        maxConcurrency: 1,
        maxQueueDepth: 1,
        queueTimeoutMs: 0.5,
      }),
  ).not.toThrow();
});

// When a drain runs before the timeout callback fires, expired work must be
// skipped deterministically rather than waiting for the timer queue.
test("draining skips expired work before the timeout callback fires", async () => {
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    maxQueueDepth: 2,
    queueTimeoutMs: 1000,
  });
  const gate = Promise.withResolvers<void>();
  const active = shaper.schedule(() => gate.promise);
  const runs: string[] = [];
  const clock = spyOn(performance, "now").mockReturnValue(0);
  try {
    const expired = shaper.schedule(async () => runs.push("expired"));
    clock.mockReturnValue(1);
    const live = shaper.schedule(async () => runs.push("live"));

    // Advance elapsed time without giving the timer queue a turn.
    clock.mockReturnValue(1000);
    gate.resolve();
    const results = await Promise.allSettled([active, expired, live]);
    expect(runs).toEqual(["live"]);
    expect(results[1]).toMatchObject({
      status: "rejected",
      reason: new Error("TrafficShaper request queued timeout (1000ms)"),
    });
    expect(results[2]?.status).toBe("fulfilled");
    expect(shaper.stats).toMatchObject({ active: 0, queued: 0 });
  } finally {
    clock.mockRestore();
  }
});

// A late drain must still honor priority ordering and FIFO tie-breaking among
// the tasks that have not expired.
test("a late drain preserves priority and FIFO among surviving tasks", async () => {
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    maxQueueDepth: 4,
    queueTimeoutMs: 1000,
  });
  const gate = Promise.withResolvers<void>();
  const running = shaper.schedule(() => gate.promise);
  const clock = spyOn(performance, "now").mockReturnValue(0);
  const order: string[] = [];
  try {
    const expired = shaper.schedule(async () => order.push("expired"), 20);
    clock.mockReturnValue(1);
    await expect(shaper.schedule(async () => {}, NaN)).rejects.toThrow(
      "Invalid priority",
    );
    const low = shaper.schedule(async () => order.push("low"), 1);
    const first = shaper.schedule(async () => {
      order.push("first");
      throw new Error("task failure");
    }, 10);
    const second = shaper.schedule(async () => order.push("second"), 10);
    clock.mockReturnValue(1000);
    gate.resolve();
    const results = await Promise.allSettled([expired, first, second, low]);
    await running;
    expect(results[0]).toMatchObject({
      status: "rejected",
      reason: new Error("TrafficShaper request queued timeout (1000ms)"),
    });
    expect(results[1]).toMatchObject({
      status: "rejected",
      reason: new Error("task failure"),
    });
    expect(order).toEqual(["first", "second", "low"]);
    expect(shaper.stats).toMatchObject({ active: 0, queued: 0 });
  } finally {
    gate.resolve();
    clock.mockRestore();
  }
});
