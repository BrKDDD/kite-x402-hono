import { describe, expect, test } from "bun:test";
import {
  TrafficShaper,
  type TrafficShaperConfig,
} from "../src/traffic-shaper.js";

/**
 * Independent scheduling reference model for TrafficShaper.
 *
 * It never calls the production queue to derive expectations. The model is a
 * deterministic FIFO/priority scheduler driven by deferred task completions:
 * each step declares enqueue / release / abort operations, and the model
 * predicts stats, execution order and rejections from its own priority-sorted
 * queue. Queue timeouts are disabled in the mixed-history model so no wall
 * clock is relied on; separate cases pin timeout and overflow behaviour.
 */

interface RefTask {
  readonly id: string;
  readonly priority: number;
  readonly abortTag?: string;
}

interface RefConfig {
  readonly maxConcurrency: number;
  readonly maxQueueDepth: number;
  readonly defaultPriority: number;
  readonly queueTimeoutMs: number;
}

interface RefState {
  readonly config: RefConfig;
  readonly active: readonly string[];
  readonly queue: readonly RefTask[];
  readonly executed: readonly string[];
  readonly rejected: readonly {
    readonly id: string;
    readonly reason: string;
  }[];
}

function refEnqueue(queue: readonly RefTask[], item: RefTask): RefTask[] {
  // Independent insertion rule: descending priority, arrival order for ties.
  const index = queue.findIndex(
    (existing) => existing.priority < item.priority,
  );
  return index === -1
    ? [...queue, item]
    : [...queue.slice(0, index), item, ...queue.slice(index)];
}

function refSchedule(
  state: RefState,
  id: string,
  priority?: number,
  signal?: AbortSignal,
): RefState {
  if (signal?.aborted) {
    return {
      ...state,
      rejected: [...state.rejected, { id, reason: "abort" }],
    };
  }
  const prio = priority ?? state.config.defaultPriority;
  if (!Number.isFinite(prio)) {
    return {
      ...state,
      rejected: [...state.rejected, { id, reason: "priority" }],
    };
  }
  if (state.active.length < state.config.maxConcurrency) {
    return {
      ...state,
      active: [...state.active, id],
      executed: [...state.executed, id],
    };
  }
  if (state.queue.length >= state.config.maxQueueDepth) {
    return {
      ...state,
      rejected: [...state.rejected, { id, reason: "overflow" }],
    };
  }
  const task = {
    id,
    priority: prio,
    ...(signal ? { abortTag: `abort-${id}` } : {}),
  };
  return { ...state, queue: refEnqueue(state.queue, task) };
}

function refRelease(state: RefState, id: string): RefState {
  let active = state.active.filter((item) => item !== id);
  let queue = [...state.queue];
  let executed = [...state.executed];
  while (active.length < state.config.maxConcurrency && queue.length > 0) {
    const next = queue.shift()!;
    active = [...active, next.id];
    executed = [...executed, next.id];
  }
  return { ...state, active, queue, executed };
}

function refAbort(state: RefState, tag: string): RefState {
  const target = state.queue.find((item) => item.abortTag === tag);
  if (target === undefined) return state;
  return {
    ...state,
    queue: state.queue.filter((item) => item !== target),
    rejected: [...state.rejected, { id: target.id, reason: "abort" }],
  };
}

interface Deferred {
  readonly promise: Promise<string>;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
}

function deferred(id: string): Deferred {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = () => res(id);
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface LiveTask {
  readonly id: string;
  readonly done: Deferred;
  readonly abortTag?: string | undefined;
  controller?: AbortController | undefined;
}

interface LiveState {
  readonly shaper: TrafficShaper;
  readonly tasks: LiveTask[];
  readonly executed: string[];
  readonly rejected: { readonly id: string; readonly reason: string }[];
  readonly settled: Map<string, string>;
}

interface LiveSnapshot {
  readonly active: readonly string[];
  readonly executed: readonly string[];
  readonly rejected: readonly {
    readonly id: string;
    readonly reason: string;
  }[];
  readonly stats: { readonly active: number; readonly queued: number };
}

function liveSchedule(
  state: LiveState,
  id: string,
  priority?: number,
  signal?: AbortSignal,
  abortTag?: string,
  controller?: AbortController,
): void {
  const done = deferred(id);
  state.tasks.push({ id, done, abortTag, controller });
  const promise = state.shaper.schedule(
    () => {
      state.executed.push(id);
      return done.promise;
    },
    priority,
    signal,
  );
  promise.then(
    () => {
      state.settled.set(id, "resolved");
    },
    (err: unknown) => {
      const reason =
        err instanceof Error && err.message.startsWith("Invalid priority")
          ? "priority"
          : err instanceof Error &&
              err.message.startsWith("TrafficShaper queue overflow")
            ? "overflow"
            : "abort";
      state.settled.set(id, reason);
      state.rejected.push({ id, reason });
    },
  );
}

function liveSnapshot(state: LiveState): LiveSnapshot {
  return {
    active: state.executed.filter((id) => !state.settled.has(id)),
    executed: [...state.executed],
    rejected: [...state.rejected],
    stats: {
      active: state.shaper.stats.active,
      queued: state.shaper.stats.queued,
    },
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function compare(
  live: LiveState,
  ref: RefState,
  maxConcurrency: number,
  maxQueueDepth: number,
): void {
  const snap = liveSnapshot(live);
  expect(snap.stats.active).toBe(ref.active.length);
  expect(snap.stats.queued).toBe(ref.queue.length);
  expect(live.shaper.stats.capacity).toBe(maxConcurrency);
  expect(live.shaper.stats.maxQueue).toBe(maxQueueDepth);
  expect(snap.active).toEqual(ref.active);
  expect(snap.executed).toEqual(ref.executed);
  expect(snap.rejected).toEqual(ref.rejected);
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

describe("traffic shaper independent scheduling reference model", () => {
  test("rejects invalid constructor limits and preserves getter-backed config", () => {
    const badConfigs: Array<Partial<TrafficShaperConfig>> = [
      { maxConcurrency: 0, maxQueueDepth: 1 },
      { maxConcurrency: 1.5, maxQueueDepth: 1 },
      { maxConcurrency: NaN, maxQueueDepth: 1 },
      { maxConcurrency: 1, maxQueueDepth: -1 },
      { maxConcurrency: 1, maxQueueDepth: 1.5 },
      { maxConcurrency: 1, maxQueueDepth: 1, defaultPriority: NaN },
      { maxConcurrency: 1, maxQueueDepth: 1, defaultPriority: Infinity },
      { maxConcurrency: 1, maxQueueDepth: 1, queueTimeoutMs: -1 },
      { maxConcurrency: 1, maxQueueDepth: 1, queueTimeoutMs: 2147483648 },
      { maxConcurrency: 1, maxQueueDepth: 1, queueTimeoutMs: NaN },
    ];
    for (const config of badConfigs) {
      expect(() => new TrafficShaper(config as TrafficShaperConfig)).toThrow();
    }

    let reads = 0;
    const shaper = new TrafficShaper({
      get maxConcurrency() {
        reads++;
        return 2;
      },
      maxQueueDepth: 1,
      queueTimeoutMs: 0,
    });
    expect(reads).toBeGreaterThanOrEqual(1);
    expect(shaper.stats).toEqual({
      active: 0,
      queued: 0,
      capacity: 2,
      maxQueue: 1,
    });
  });

  test("rejects aborted signals and non-finite priorities before touching capacity", async () => {
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: 0,
      queueTimeoutMs: 0,
    });
    const controller = new AbortController();
    controller.abort(new Error("pre-aborted"));
    await expect(
      shaper.schedule(async () => "never", 5, controller.signal),
    ).rejects.toThrow("pre-aborted");
    await expect(shaper.schedule(async () => "never", NaN)).rejects.toThrow(
      "Invalid priority",
    );
    expect(shaper.stats).toEqual({
      active: 0,
      queued: 0,
      capacity: 1,
      maxQueue: 0,
    });
  });

  test("enforces overflow and drains queued tasks in priority order", async () => {
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: 1,
      queueTimeoutMs: 0,
    });
    const order: string[] = [];
    const first = deferred("first");
    const second = deferred("second");

    const pFirst = shaper.schedule(() => {
      order.push("first");
      return first.promise;
    }, 1);
    const pLow = shaper.schedule(() => {
      order.push("low");
      return second.promise;
    }, 1);
    await expect(
      shaper.schedule(async () => {
        order.push("overflow");
        return "overflow";
      }, 100),
    ).rejects.toThrow("queue overflow");

    first.resolve();
    await pFirst;
    expect(shaper.stats.active).toBe(1);
    expect(shaper.stats.queued).toBe(0);
    second.resolve();
    await expect(pLow).resolves.toBe("second");
    expect(order).toEqual(["first", "low"]);
    expect(shaper.stats.active).toBe(0);
  });

  test("propagates task errors and releases the concurrency slot", async () => {
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: 1,
      queueTimeoutMs: 0,
    });
    const gate = deferred("gate");
    const pActive = shaper.schedule(() => gate.promise, 1);
    const pFail = shaper.schedule(async () => {
      throw new Error("task failed");
    }, 1);
    const failure = pFail.then(
      () => undefined,
      (err: unknown) => err,
    );
    gate.resolve();
    await expect(pActive).resolves.toBe("gate");
    expect((await failure) instanceof Error).toBe(true);
    expect(((await failure) as Error).message).toBe("task failed");
    expect(shaper.stats.active).toBe(0);
    expect(shaper.stats.queued).toBe(0);
  });

  test("breaks priority ties by arrival order inside a mixed-priority queue", async () => {
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: 4,
      queueTimeoutMs: 0,
    });
    const gate = deferred("gate");
    const order: string[] = [];
    const pActive = shaper.schedule(() => {
      order.push("high");
      return gate.promise;
    }, 9);
    const enqueue = (id: string, priority: number) =>
      shaper.schedule(() => {
        order.push(id);
        return Promise.resolve(id);
      }, priority);
    const p1 = enqueue("tie-1", 5);
    const p2 = enqueue("tie-2", 5);
    const p3 = enqueue("low", 1);
    const pTie = enqueue("tie-3", 5);
    gate.resolve();
    await Promise.all([pActive, p1, p2, p3, pTie]);
    expect(order).toEqual(["high", "tie-1", "tie-2", "tie-3", "low"]);
  });

  test("removes an aborted queued task without executing it", async () => {
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: 2,
      queueTimeoutMs: 0,
    });
    const active = deferred("active");
    const executed: string[] = [];
    const controller = new AbortController();
    const pActive = shaper.schedule(() => {
      executed.push("active");
      return active.promise;
    }, 1);
    const pCancelled = shaper.schedule(
      () => {
        executed.push("cancelled");
        return Promise.resolve("cancelled");
      },
      9,
      controller.signal,
    );
    const pLater = shaper.schedule(() => {
      executed.push("later");
      return Promise.resolve("later");
    }, 0);

    expect(shaper.stats.queued).toBe(2);
    controller.abort(new Error("cancelled"));
    await expect(pCancelled).rejects.toThrow("cancelled");
    expect(shaper.stats.queued).toBe(1);

    active.resolve();
    await pActive;
    await expect(pLater).resolves.toBe("later");
    expect(executed).toEqual(["active", "later"]);
  });

  test("a timed-out task leaves the queue before the next task runs", async () => {
    const shaper = new TrafficShaper({
      maxConcurrency: 1,
      maxQueueDepth: 2,
      queueTimeoutMs: 20,
    });
    const active = deferred("active");
    const executed: string[] = [];
    const pActive = shaper.schedule(() => {
      executed.push("active");
      return active.promise;
    }, 1);
    const pExpired = shaper.schedule(() => {
      executed.push("expired");
      return Promise.resolve("expired");
    }, 10);
    await expect(pExpired).rejects.toThrow("queued timeout");

    const pKeep = shaper.schedule(() => {
      executed.push("keep");
      return Promise.resolve("keep");
    }, 10);
    expect(shaper.stats.queued).toBe(1);
    active.resolve();
    await pActive;
    await expect(pKeep).resolves.toBe("keep");
    expect(executed).toEqual(["active", "keep"]);
  });

  test("agrees with the priority scheduler over deterministic mixed histories", async () => {
    let steps = 0;
    let queuedAborts = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const random = seededRandom(seed * 1103515245);
      const maxConcurrency = 1 + Math.floor(random() * 2);
      const maxQueueDepth = 2 + Math.floor(random() * 3);
      const config: RefConfig = {
        maxConcurrency,
        maxQueueDepth,
        defaultPriority: 10,
        queueTimeoutMs: 0,
      };
      const live: LiveState = {
        shaper: new TrafficShaper(config),
        tasks: [],
        executed: [],
        rejected: [],
        settled: new Map(),
      };
      let ref: RefState = {
        config,
        active: [],
        queue: [],
        executed: [],
        rejected: [],
      };
      let counter = 0;

      for (let step = 0; step < 30; step++) {
        const roll = random();
        if (roll < 0.6) {
          const id = `t${seed}-${counter++}`;
          const priority = Math.floor(random() * 5) - 2;
          const useAbort = random() < 0.2;
          const abortTag = useAbort ? `abort-${id}` : undefined;
          let signal: AbortSignal | undefined;
          let controller: AbortController | undefined;
          if (useAbort) {
            controller = new AbortController();
            signal = controller.signal;
          }
          if (random() < 0.05) controller?.abort(new Error("pre"));
          liveSchedule(live, id, priority, signal, abortTag, controller);
          ref = refSchedule(ref, id, priority, signal);
        } else if (roll < 0.9 && ref.active.length > 0) {
          const id = ref.active[Math.floor(random() * ref.active.length)]!;
          const task = live.tasks.find((item) => item.id === id)!;
          task.done.resolve();
          ref = refRelease(ref, id);
        } else if (ref.queue.length > 0) {
          const item = ref.queue.find((task) => task.abortTag !== undefined);
          if (item?.abortTag !== undefined) {
            const task = live.tasks.find((t) => t.id === item.id)!;
            task.controller!.abort(new Error("queued-cancel"));
            ref = refAbort(ref, item.abortTag);
            queuedAborts++;
          }
        }
        await flush();
        compare(live, ref, maxConcurrency, maxQueueDepth);
        steps++;
      }
      while (ref.active.length > 0) {
        const id = ref.active[0]!;
        const task = live.tasks.find((item) => item.id === id)!;
        task.done.resolve();
        ref = refRelease(ref, id);
        await flush();
        compare(live, ref, maxConcurrency, maxQueueDepth);
      }
      expect(live.settled.size).toBe(live.tasks.length);
    }
    expect(steps).toBe(120);
    expect(queuedAborts).toBeGreaterThan(0);
  });
});
