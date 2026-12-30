// Copy this file into the clean consumer directory before compiling it.
// Resolving the package by name exercises the published exports and declarations.
import {
  LatencyHistogram,
  parsePrice,
  resolveNetwork,
  type KiteNetwork,
} from "kite-x402-hono";

for (const [chainId, expectedAmount] of [
  [2366, "1"],
  [2368, "1000000000000"],
] as const) {
  const chain: KiteNetwork | undefined = resolveNetwork(chainId);
  if (!chain || chain.network !== `eip155:${chainId}`)
    throw new Error(`Unexpected Kite network for ${chainId}`);
  const quote = parsePrice("0.000001", chain);
  const amount: string = quote.amount;
  if (amount !== expectedAmount || quote.asset !== chain.asset)
    throw new Error(`Unexpected atomic quote for ${chain.network}`);
}

const latency = new LatencyHistogram([10, 50]);
for (const ms of [10, 11, 50, 51]) latency.record(ms);
const { buckets, overflowCount, totalCount } = latency.getStats();
const observed: number = buckets.reduce(
  (sum: number, bucket) => sum + bucket.count,
  overflowCount,
);
if (observed !== 4 || totalCount !== observed || overflowCount !== 1)
  throw new Error("Unexpected latency bucket totals");

console.log(
  "Packed TypeScript consumer verified Kite quotes and latency totals.",
);
