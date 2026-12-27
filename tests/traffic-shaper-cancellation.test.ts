import { expect, test } from "bun:test";
import { TrafficShaper } from "../src/traffic-shaper.js";

test("aborting a queued task frees its slot and prevents the callback from running", async () => {
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    maxQueueDepth: 1,
    queueTimeoutMs: 0,
  });
  const gate = Promise.withResolvers<string>();
  const running = shaper.schedule(() => gate.promise);
  const controller = new AbortController();
  const reason = new Error("caller cancelled");
  const calls: string[] = [];
  const queued = shaper
    .schedule(async () => calls.push("cancelled"), 1, controller.signal)
    .catch((error: unknown) => error);

  try {
    expect(shaper.stats.queued).toBe(1);
    controller.abort(reason);
    expect(shaper.stats.queued).toBe(0);
    expect(await queued).toBe(reason);

    const replacement = shaper.schedule(async () => calls.push("replacement"));
    gate.resolve("original");
    expect(await running).toBe("original");
    await replacement;
    expect(calls).toEqual(["replacement"]);
    expect(shaper.stats).toMatchObject({ active: 0, queued: 0 });
  } finally {
    gate.resolve("original");
    await Promise.all([running, queued]);
  }
});

test("a pre-aborted signal rejects before the callback is admitted", async () => {
  const shaper = new TrafficShaper({ maxConcurrency: 1, maxQueueDepth: 1 });
  const reason = new Error("expired request");
  await expect(
    shaper.schedule(async () => "should not run", 1, AbortSignal.abort(reason)),
  ).rejects.toBe(reason);
  expect(shaper.stats).toMatchObject({ active: 0, queued: 0 });
});

test("a waiting signal belongs to queue admission through the start of work", async () => {
  const shaper = new TrafficShaper({ maxConcurrency: 1, maxQueueDepth: 1 });
  const gate = Promise.withResolvers<string>();
  const first = shaper.schedule(() => gate.promise);
  const controller = new AbortController();
  const second = shaper.schedule(
    async () => {
      controller.abort();
      return "ran";
    },
    undefined,
    controller.signal,
  );
  gate.resolve("initial");
  expect(await first).toBe("initial");
  expect(await second).toBe("ran");
  expect(shaper.stats).toMatchObject({ active: 0, queued: 0 });
});

test("a shared signal cancels queued work even when another listener stops propagation", async () => {
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    maxQueueDepth: 1,
    queueTimeoutMs: 0,
  });
  const gate = Promise.withResolvers<void>();
  const running = shaper.schedule(() => gate.promise);
  const controller = new AbortController();
  controller.signal.addEventListener("abort", (event) =>
    event.stopImmediatePropagation(),
  );
  const calls: string[] = [];
  const queued = shaper
    .schedule(async () => calls.push("cancelled"), 1, controller.signal)
    .catch((error: unknown) => error);

  const reason = new Error("cancelled");
  controller.abort(reason);
  const depth = shaper.stats.queued;
  gate.resolve();
  await running;
  const result = await queued;
  expect(calls).toEqual([]);
  expect(depth).toBe(0);
  expect(result).toBe(reason);
});
