import { describe, expect, test } from "bun:test";
import { LatencyHistogram } from "../src/index.js";

// 公开快照采用互斥分桶；用各上界的累积分布差值作参考，避免复制生产首命中循环。
const bounds = [10, 25, 50, 100, 250, 500, 1000, 2500];

function expectedStats(samples: readonly number[]) {
  const cumulative = bounds.map(
    (upper) => samples.filter((sample) => sample <= upper).length,
  );
  return {
    totalCount: samples.length,
    averageMs:
      samples.length === 0
        ? 0
        : samples.reduce((sum, sample) => sum + sample, 0) / samples.length,
    buckets: bounds.map((le, index) => ({
      le,
      count: cumulative[index]! - (cumulative[index - 1] ?? 0),
    })),
    overflowCount: samples.length - cumulative.at(-1)!,
  };
}

describe("LatencyHistogram public statistics", () => {
  test("starts with finite empty statistics and accepts zero duration", () => {
    const histogram = new LatencyHistogram();
    expect(histogram.getStats()).toEqual(expectedStats([]));
    histogram.record(0);
    histogram.record(-0);
    expect(histogram.getStats()).toEqual(expectedStats([0, 0]));
    expect(JSON.parse(JSON.stringify(histogram.getStats()))).toEqual(
      histogram.getStats(),
    );
  });

  test("includes each exact upper edge without absorbing the next fraction", () => {
    for (const [index, upper] of bounds.entries()) {
      const histogram = new LatencyHistogram();
      const samples = [upper - 0.25, upper, upper + 0.25];
      for (const sample of samples) histogram.record(sample);
      const stats = histogram.getStats();
      expect(stats).toEqual(expectedStats(samples));
      expect(stats.buckets[index]!.count).toBe(2);
      if (index === bounds.length - 1) {
        expect(stats.overflowCount).toBe(1);
      } else {
        expect(stats.buckets[index + 1]!.count).toBe(1);
        expect(stats.overflowCount).toBe(0);
      }
    }
  });

  test("matches an independent cumulative-distribution reference over mixed samples", () => {
    const histogram = new LatencyHistogram();
    const samples: number[] = [];
    let seed = 0x42a1b7;
    for (let index = 0; index < 1024; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      // 四分之一毫秒保持总和精确；覆盖多个桶和2500ms以上的正常慢请求。
      const sample =
        index % 17 === 0
          ? bounds[Math.floor(index / 17) % bounds.length]!
          : (seed % 16385) / 4;
      samples.push(sample);
      histogram.record(sample);
      if (index < 17 || index % 64 === 63 || index === 1023) {
        const stats = histogram.getStats();
        expect(stats).toEqual(expectedStats(samples));
        expect(
          stats.buckets.reduce((sum, bucket) => sum + bucket.count!, 0) +
            stats.overflowCount!,
        ).toBe(stats.totalCount);
        expect(Number.isFinite(stats.averageMs)).toBe(true);
      }
    }
    expect(histogram.getStats().overflowCount).toBeGreaterThan(0);
    expect(
      histogram.getStats().buckets.every((bucket) => bucket.count! > 0),
    ).toBe(true);
  });

  test("rejects invalid observations without changing any existing statistic", () => {
    const histogram = new LatencyHistogram();
    const accepted = [0, 9.75, 25, 50.25, 2501];
    for (const sample of accepted) histogram.record(sample);
    for (const invalid of [NaN, Infinity, -Infinity, -0.25, -1]) {
      const before = histogram.getStats();
      expect(() => histogram.record(invalid)).toThrow("Invalid duration");
      expect(histogram.getStats()).toEqual(before);
      expect(histogram.getStats()).toEqual(expectedStats(accepted));
    }
    histogram.record(100);
    expect(histogram.getStats()).toEqual(expectedStats([...accepted, 100]));
  });

  test("isolates historical snapshots and independent histogram instances", () => {
    const histogram = new LatencyHistogram();
    const other = new LatencyHistogram();
    const accepted = [10, 10.25, 3000];
    for (const sample of accepted) histogram.record(sample);
    const historical = histogram.getStats();
    const historicalValue = structuredClone(historical);
    const changed = histogram.getStats();
    // 调用方修改返回的统计对象、桶记录或数组，不得改写后续观察或另一个实例。
    changed.totalCount = 999;
    changed.averageMs = -1;
    changed.overflowCount = 999;
    changed.buckets[0]!.le = -1;
    changed.buckets[0]!.count = 999;
    changed.buckets.length = 0;
    expect(histogram.getStats()).toEqual(expectedStats(accepted));
    other.record(25);
    histogram.record(500);
    expect(histogram.getStats()).toEqual(expectedStats([...accepted, 500]));
    expect(other.getStats()).toEqual(expectedStats([25]));
    expect(historical).toEqual(historicalValue);
  });
});
