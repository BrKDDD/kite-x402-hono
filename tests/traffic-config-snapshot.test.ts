import { expect, test } from "bun:test";
import { TrafficShaper } from "../src/traffic-shaper.js";

test("installed concurrency uses the validated first value", async () => {
  let reads = 0;
  const shaper = new TrafficShaper({
    get maxConcurrency() {
      return ++reads <= 2 ? 1 : 0;
    },
    maxQueueDepth: 1,
    queueTimeoutMs: 10,
  });
  expect(shaper.stats.capacity).toBe(1);
  expect(await shaper.schedule(async () => "ran")).toBe("ran");
});

test("installed queue depth cannot change after its validation", () => {
  let reads = 0;
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    get maxQueueDepth() {
      return ++reads <= 2 ? 1 : -1;
    },
    queueTimeoutMs: 0,
  });
  expect(shaper.stats.maxQueue).toBe(1);
});

test("a finite first default priority cannot turn into NaN at installation", async () => {
  let reads = 0;
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    maxQueueDepth: 1,
    get defaultPriority() {
      return ++reads === 1 ? 5 : NaN;
    },
  });
  await expect(shaper.schedule(async () => "ran")).resolves.toBe("ran");
});

test("the accepted queue timeout is the timer delay installed for queued work", async () => {
  let reads = 0;
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    maxQueueDepth: 1,
    get queueTimeoutMs() {
      return ++reads <= 3 ? 25 : -1;
    },
  });
  const native = globalThis.setTimeout;
  const delays: number[] = [];
  let release!: () => void;
  // 观察真实计时器收到的等待参数，避免用机器负载决定测试是否成功。
  globalThis.setTimeout = ((handler: any, delay: number, ...args: any[]) => {
    delays.push(delay);
    return native(handler, delay, ...args);
  }) as typeof setTimeout;
  const active = shaper.schedule(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const queued = shaper.schedule(async () => "queued ran");
  try {
    expect(delays).toEqual([25]);
  } finally {
    try {
      release();
      await Promise.all([active, queued]);
    } finally {
      globalThis.setTimeout = native;
    }
  }
});

test("an invalid first concurrency cannot be laundered by later reads", () => {
  let reads = 0;
  expect(
    () =>
      new TrafficShaper({
        get maxConcurrency() {
          return ++reads === 1 ? 0 : 1;
        },
        maxQueueDepth: 1,
      }),
  ).toThrow("Invalid queue limits");
});

test("each supported configuration getter is read exactly once", () => {
  const reads = { concurrency: 0, depth: 0, priority: 0, timeout: 0 };
  new TrafficShaper({
    get maxConcurrency() {
      reads.concurrency++;
      return 1;
    },
    get maxQueueDepth() {
      reads.depth++;
      return 1;
    },
    get defaultPriority() {
      reads.priority++;
      return 10;
    },
    get queueTimeoutMs() {
      reads.timeout++;
      return 0;
    },
  });
  expect(reads).toEqual({ concurrency: 1, depth: 1, priority: 1, timeout: 1 });
});

test("plain config remains isolated and unsupported getters are not read", async () => {
  const config = {
    maxConcurrency: 1,
    maxQueueDepth: 2,
    queueTimeoutMs: 0,
    get unused() {
      throw new Error("unsupported getter");
    },
  };
  const shaper = new TrafficShaper(config);
  config.maxConcurrency = 0;
  config.maxQueueDepth = -1;
  expect(shaper.stats.capacity).toBe(1);
  expect(shaper.stats.maxQueue).toBe(2);
  expect(await shaper.schedule(async () => "ran")).toBe("ran");
});

test("ordinary invalid fixed limits still fail construction", () => {
  for (const invalid of [
    { maxConcurrency: 0 },
    { maxConcurrency: NaN },
    { maxQueueDepth: -1 },
    { maxQueueDepth: NaN },
    { defaultPriority: Infinity },
    { queueTimeoutMs: -1 },
    { queueTimeoutMs: 2147483648 },
  ]) {
    expect(
      () =>
        new TrafficShaper({ maxConcurrency: 1, maxQueueDepth: 2, ...invalid }),
    ).toThrow("Invalid queue limits");
  }
});

test("an undefined first default priority retains its documented fallback", async () => {
  let reads = 0,
    release!: () => void;
  const shaper = new TrafficShaper({
    maxConcurrency: 1,
    maxQueueDepth: 2,
    queueTimeoutMs: 0,
    get defaultPriority() {
      // 模拟JS调用方getter的undefined首值；断言类型只构造运行时边界。
      return ++reads === 1 ? (undefined as unknown as number) : 88;
    },
  });
  const order: string[] = [];
  const active = shaper.schedule(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const implicit = shaper.schedule(async () => {
    order.push("implicit ten");
  });
  const explicit = shaper.schedule(async () => {
    order.push("explicit twenty");
  }, 20);
  release();
  await Promise.all([active, implicit, explicit]);
  expect(order).toEqual(["explicit twenty", "implicit ten"]);
});

test("invalid earlier fields do not consult later supported getters", () => {
  // 已判定无效时保持原短路次序，不让未使用配置getter改变错误来源。
  const later = () => {
    throw new Error("later getter should not run");
  };
  expect(
    () =>
      new TrafficShaper({
        maxConcurrency: 0,
        get maxQueueDepth() {
          return later();
        },
      }),
  ).toThrow("Invalid queue limits");
  expect(
    () =>
      new TrafficShaper({
        maxConcurrency: 1,
        maxQueueDepth: -1,
        get defaultPriority() {
          return later();
        },
      }),
  ).toThrow("Invalid queue limits");
  expect(
    () =>
      new TrafficShaper({
        maxConcurrency: 1,
        maxQueueDepth: 1,
        defaultPriority: NaN,
        get queueTimeoutMs() {
          return later();
        },
      }),
  ).toThrow("Invalid queue limits");
});

test("nullish optional values and fractional or maximum timers keep existing semantics", () => {
  const defaults = new TrafficShaper({ maxConcurrency: 1, maxQueueDepth: 0 });
  expect(defaults.stats).toEqual({
    active: 0,
    queued: 0,
    capacity: 1,
    maxQueue: 0,
  });
  for (const queueTimeoutMs of [0, 0.5, 2147483647]) {
    expect(
      () =>
        new TrafficShaper({
          maxConcurrency: 1,
          maxQueueDepth: 1,
          queueTimeoutMs,
        }),
    ).not.toThrow();
  }
});
