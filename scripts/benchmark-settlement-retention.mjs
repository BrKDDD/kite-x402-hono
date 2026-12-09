// 本地合成数据只测内存保留成本，不代表真实结算或链上凭证。
import { performance } from "node:perf_hooks";
import { SettlementReconciler } from "../dist/settlement-reconciler.js";
const results = [];
for (const capacity of [100, 5000, 50000]) {
  for (const payerCount of [1, 32]) {
    for (let sample = 0; sample < 3; sample++) {
      const store = new SettlementReconciler(capacity, "kite-testnet");
      const receipt = (i) => ({
        txHash: `synthetic-${i}`,
        payer: `payer-${i % payerCount}`,
        payTo: "recipient",
        amount: 1n,
        network: "kite-testnet",
        timestamp: i,
        success: true,
      });
      for (let i = 0; i < capacity; i++) store.record(receipt(i));
      const writes = 20000;
      const start = performance.now();
      for (let i = capacity; i < capacity + writes; i++)
        store.record(receipt(i));
      const elapsedMs = performance.now() - start;
      const summary = store.getSummary();
      if (
        store.size() !== capacity ||
        summary.totalSettledAmount !== BigInt(capacity)
      )
        throw new Error("Benchmark invariant failed");
      results.push({
        capacity,
        payerCount,
        sample,
        writes,
        elapsedMs,
        nsPerWrite: (elapsedMs * 1e6) / writes,
      });
    }
  }
}
console.log(JSON.stringify({ runtime: process.versions, results }));
