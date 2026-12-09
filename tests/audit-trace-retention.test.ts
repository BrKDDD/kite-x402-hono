import { expect, test } from "bun:test";
import { AuditTraceEmitter, type AuditEventTrace } from "../src/index.js";

type Input = Omit<AuditEventTrace, "timestamp">;

function event(index: number): Input {
  return {
    traceId: `retained-${index}`,
    eventType: "PAYMENT_VERIFIED",
    latencyMs: index,
    metadata: { diagnostic: { sequence: [index] } },
  };
}

test("audit retention matches an ordered array over repeated complete wraps", () => {
  for (const capacity of [1, 2, 3, 7]) {
    const emitter = new AuditTraceEmitter(capacity);
    const reference: AuditEventTrace[] = [];
    for (let index = 0; index < capacity * 6 + 3; index++) {
      // 参考模型始终移动数组；只比较公开结果，不读取缓冲区内部游标。
      reference.push(emitter.emit(event(index)));
      if (reference.length > capacity) reference.shift();
      expect(emitter.getTraces()).toEqual(reference);
    }
  }
});

test("clear discards the previous wrap position before filling and wrapping again", () => {
  const emitter = new AuditTraceEmitter(3);
  for (let index = 0; index < 8; index++) emitter.emit(event(index));
  emitter.clear();
  expect(emitter.getTraces()).toEqual([]);

  for (let index = 8; index < 14; index++) {
    emitter.emit(event(index));
    const first = Math.max(8, index - 2);
    expect(emitter.getTraces().map((trace) => trace.traceId)).toEqual(
      Array.from(
        { length: index - first + 1 },
        (_, offset) => `retained-${first + offset}`,
      ),
    );
  }
  emitter.clear();
  emitter.clear();
  expect(emitter.getTraces()).toEqual([]);
});

test("failed validation and cloning preserve a full buffer and its next eviction", () => {
  const emitter = new AuditTraceEmitter(3);
  for (let index = 0; index < 5; index++) emitter.emit(event(index));
  const before = emitter.getTraces();

  expect(() => emitter.emit({ ...event(5), latencyMs: -1 })).toThrow(
    "Invalid trace latency",
  );
  expect(emitter.getTraces()).toEqual(before);
  // 函数不能 structuredClone；失败不能提前占用槽位或丢掉最旧的有效事件。
  expect(() =>
    emitter.emit({ ...event(5), metadata: { callback: () => {} } }),
  ).toThrow();
  expect(emitter.getTraces()).toEqual(before);
  const next = emitter.emit(event(5));
  expect(emitter.getTraces()).toEqual([...before.slice(1), next]);
});

test("caller, returned event and ordered snapshots stay isolated after eviction", () => {
  const emitter = new AuditTraceEmitter(2);
  const input = event(0);
  const returned = emitter.emit(input);
  emitter.emit(event(1));
  input.metadata!.diagnostic.sequence.push(100);
  returned.metadata!.diagnostic.sequence.push(200);
  expect(emitter.getTraces()[0]?.metadata!.diagnostic.sequence).toEqual([0]);

  emitter.emit(event(2));
  const snapshot = emitter.getTraces();
  snapshot[0]!.metadata!.diagnostic.sequence.push(300);
  snapshot[1]!.traceId = "changed-outside";
  expect(emitter.getTraces().map((trace) => trace.traceId)).toEqual([
    "retained-1",
    "retained-2",
  ]);
  expect(emitter.getTraces()[0]?.metadata!.diagnostic.sequence).toEqual([1]);
});

test("large accepted limits allocate only the traces actually emitted", () => {
  // 原构造器允许安全整数上限；循环缓冲区不能据此一次性预分配数组。
  const emitter = new AuditTraceEmitter(Number.MAX_SAFE_INTEGER);
  const first = emitter.emit(event(0));
  const second = emitter.emit(event(1));
  expect(emitter.getTraces()).toEqual([first, second]);
  emitter.clear();
  expect(emitter.getTraces()).toEqual([]);
});
