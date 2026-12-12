// 先运行 npm run build，再用 bun benchmarks/audit-trace-retention.mjs 测量。
// 测量公开 emit 的完整成本；这些本机数据不是 CI 阈值或整条支付链路的性能。
import { AuditTraceEmitter } from "../dist/index.js";

const sample = {
  traceId: "local-profile",
  eventType: "PAYMENT_VERIFIED",
  latencyMs: 7,
  metadata: { operation: "offline-profile", observed: true },
};
const rows = [];
let checksum = 0;
for (const capacity of [500, 10_000, 50_000]) {
  const samples = [];
  for (let round = 0; round < 3; round++) {
    const emitter = new AuditTraceEmitter(capacity);
    for (let i = 0; i < capacity + 1_000; i++) emitter.emit(sample);
    const started = performance.now();
    for (let i = 0; i < 5_000; i++) checksum += emitter.emit(sample).latencyMs;
    samples.push(((performance.now() - started) * 1_000_000) / 5_000);
    if (emitter.getTraces().length !== capacity)
      throw new Error("retention changed");
    emitter.clear();
  }
  rows.push({
    capacity,
    iterations: 5_000,
    nanosecondsPerEmit: samples,
    median: [...samples].sort((a, b) => a - b)[1],
  });
}
console.log(
  JSON.stringify({
    runtime: process.versions.bun
      ? `Bun ${process.versions.bun}`
      : `Node ${process.versions.node}`,
    rows,
    checksum,
  }),
);
