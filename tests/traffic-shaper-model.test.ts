import { expect, test } from "bun:test";
import { TrafficShaper } from "../src/traffic-shaper.js";

type Outcome =
  | { kind: "value"; value: string }
  | { kind: "failure"; error: Error }
  | { kind: "overflow" }
  | { kind: "unexpected"; error: unknown };

interface Task {
  id: number;
  priority: number;
  failure: Error;
  promise: Promise<string>;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
}

// 只使用公开schedule/stats；参照模型按任务集合选最大优先级与最早到达者，
// 不读取生产队列、随机ID或并发计数，也不复用生产的排序插入实现。
async function compareLifecycle(
  capacity: number,
  queueDepth: number,
  seed: number,
) {
  const shaper = new TrafficShaper({
    maxConcurrency: capacity,
    maxQueueDepth: queueDepth,
    defaultPriority: 10,
    // 本模型隔离优先级/容量/结果生命周期；真实时间到期由既有独立回归覆盖。
    queueTimeoutMs: 0,
  });
  const tasks = new Map<number, Task>();
  const running = new Map<number, Task>();
  const waiting = new Map<number, Task>();
  const expectedOutcomes = new Map<number, Outcome>();
  const actualOutcomes = new Map<number, Outcome>();
  const expectedStarts: number[] = [];
  const actualStarts: number[] = [];
  const tracked: Promise<void>[] = [];
  let nextId = 0;
  let random = seed;
  let overflowCount = 0;
  let failureCount = 0;
  let successCount = 0;
  let defaultCount = 0;
  const draw = () => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return random;
  };
  const startExpected = (task: Task) => {
    running.set(task.id, task);
    expectedStarts.push(task.id);
  };
  const admitWaiting = () => {
    while (running.size < capacity && waiting.size > 0) {
      // 与生产数组插入不同：扫描全部候选，显式按(priority降序,id升序)选择。
      const chosen = [...waiting.values()].reduce((best, task) =>
        task.priority > best.priority ||
        (task.priority === best.priority && task.id < best.id)
          ? task
          : best,
      );
      waiting.delete(chosen.id);
      startExpected(chosen);
    }
  };
  const flush = async () => {
    // 只推进Promise继续体，不依赖睡眠、墙钟或虚拟定时器。
    for (let turn = 0; turn < 12; turn++) await Promise.resolve();
  };
  const compare = () => {
    expect(actualStarts).toEqual(expectedStarts);
    expect(shaper.stats).toEqual({
      active: running.size,
      queued: waiting.size,
      capacity,
      maxQueue: queueDepth,
    });
    expect(actualOutcomes).toEqual(expectedOutcomes);
    for (const [id, outcome] of expectedOutcomes) {
      if (outcome.kind === "failure") {
        const actual = actualOutcomes.get(id);
        expect(actual?.kind).toBe("failure");
        if (actual?.kind === "failure")
          expect(actual.error).toBe(outcome.error);
      }
    }
  };
  const enqueue = async (priority?: number) => {
    const id = nextId++;
    let resolve!: Task["resolve"];
    let reject!: Task["reject"];
    const promise = new Promise<string>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const task: Task = {
      id,
      priority: priority ?? 10,
      failure: new Error(`synthetic task failure ${id}`),
      promise,
      resolve,
      reject,
    };
    tasks.set(id, task);
    if (priority === undefined) defaultCount++;
    if (running.size < capacity) startExpected(task);
    else if (waiting.size < queueDepth) waiting.set(id, task);
    else {
      expectedOutcomes.set(id, { kind: "overflow" });
      overflowCount++;
    }
    // 所有拒绝都立即被观察，故意失败的任务不会制造未处理的Promise拒绝。
    tracked.push(
      shaper
        .schedule(() => {
          actualStarts.push(id);
          return task.promise;
        }, priority)
        .then(
          (value) => {
            actualOutcomes.set(id, { kind: "value", value });
          },
          (error: unknown) => {
            actualOutcomes.set(
              id,
              error === task.failure
                ? { kind: "failure", error: task.failure }
                : error instanceof Error &&
                    error.message.includes("queue overflow")
                  ? { kind: "overflow" }
                  : { kind: "unexpected", error },
            );
          },
        ),
    );
    await flush();
    compare();
  };
  const complete = async (position: number, fail: boolean) => {
    const task = [...running.values()][position % running.size]!;
    running.delete(task.id);
    if (fail) {
      expectedOutcomes.set(task.id, { kind: "failure", error: task.failure });
      failureCount++;
      task.reject(task.failure);
    } else {
      const value = `completed task ${task.id}`;
      expectedOutcomes.set(task.id, { kind: "value", value });
      successCount++;
      task.resolve(value);
    }
    admitWaiting();
    await flush();
    compare();
  };
  try {
    // 强制前奏确保每条轨迹真正出现满载、同优先级FIFO、较高优先级和溢出；
    // 不能仅依赖随机分支碰巧覆盖这些业务状态。
    for (let i = 0; i < capacity; i++) await enqueue();
    const prelude = [4, 4, 11, 0, -1, 10, 11, 4, 10];
    for (let i = 0; i < queueDepth; i++) await enqueue(prelude[i]!);
    await enqueue(100);
    await complete(0, false);
    // 明确使已出队的任务失败，保证每条轨迹覆盖processNext的错误传递。
    const queuedStart = [...running.values()].findIndex(
      (task) => task.id >= capacity,
    );
    expect(queuedStart).toBeGreaterThanOrEqual(0);
    await complete(queuedStart, true);
    const priorities = [undefined, -1, 0, 4, 10, 11] as const;
    for (let step = 0; step < 384; step++) {
      const choice = draw();
      if (running.size === 0 || choice % 10 < 6) {
        await enqueue(priorities[(choice >>> 8) % priorities.length]);
      } else {
        await complete(choice >>> 16, (choice >>> 5) % 3 === 0);
      }
    }
    while (running.size > 0) {
      const choice = draw();
      await complete(choice >>> 16, choice % 5 === 0);
    }
    expect(waiting.size).toBe(0);
    expect(overflowCount).toBeGreaterThan(0);
    expect(failureCount).toBeGreaterThan(0);
    expect(successCount).toBeGreaterThan(0);
    expect(defaultCount).toBeGreaterThan(0);
    expect(new Set(actualStarts).size).toBe(actualStarts.length);
    expect(actualOutcomes.size).toBe(tasks.size);
    // 再次使用归零后的同一实例，确认已完成/失败的任务没有遗留占用。
    await enqueue(4);
    await complete(0, false);
    await Promise.all(tracked);
    compare();
  } finally {
    // 断言失败也释放本夹具创建的gate；不用墙钟超时掩盖丢失任务或错误顺序。
    for (const task of tasks.values()) task.resolve("fixture cleanup");
    await flush();
  }
}

for (const [capacity, depth] of [
  [1, 3],
  [2, 5],
  [4, 9],
] as const) {
  for (const seed of [0x12345678, 0x6e6f6465]) {
    test(`public priority lifecycle model capacity=${capacity} depth=${depth} seed=${seed}`, async () => {
      await compareLifecycle(capacity, depth, seed);
    });
  }
}
