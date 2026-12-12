// 公开调用入口的本地持续写入基准；只报告测量结果，不设置环境敏感的通过阈值。
import { performance } from "node:perf_hooks";
import { ReceiptMemoryCache } from "../dist/index.js";

const rows = [];
let checksum = 0;
for (const capacity of [100, 1000, 10000]) {
  const samples = [];
  for (let sample = 0; sample < 5; sample++) {
    let now = 1000;
    const cache = new ReceiptMemoryCache(1000000, capacity, () => now++);
    const data = (id) => ({
      receiptId: id,
      payer: "fixture-payer",
      amount: "1",
      timestamp: 1,
    });
    for (let i = 0; i < capacity; i++)
      cache.set(`warm-${i}`, data(`warm-${i}`));
    const start = performance.now();
    for (let i = 0; i < 2000; i++) cache.set(`new-${i}`, data(`new-${i}`));
    samples.push(((performance.now() - start) * 1e6) / 2000);
    if (
      cache.get("warm-0") !== null ||
      cache.get("new-1999")?.receiptId !== "new-1999"
    )
      throw new Error("Unexpected retention");
    checksum += 2000;
  }
  samples.sort((a, b) => a - b);
  rows.push({
    capacity,
    operationsPerSample: 2000,
    samples: 5,
    medianNsPerSet: samples[2],
    minNs: samples[0],
    maxNs: samples[4],
  });
}
console.log(
  JSON.stringify({
    runtime: process.versions.bun
      ? `Bun ${process.versions.bun}`
      : `Node ${process.version}`,
    rows,
    checksum,
  }),
);
