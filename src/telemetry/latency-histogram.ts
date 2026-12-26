export class LatencyHistogram {
  private readonly buckets: readonly number[];
  private readonly counts: number[];
  private totalCount = 0;
  private sumMs = 0;

  /** Bounds are finite, nonnegative and strictly increasing, in milliseconds. */
  constructor(
    bounds: readonly number[] = [10, 25, 50, 100, 250, 500, 1000, 2500],
  ) {
    const buckets = [...bounds];
    if (
      buckets.length === 0 ||
      buckets.some(
        (bound, index) =>
          !Number.isFinite(bound) ||
          bound < 0 ||
          (index > 0 && bound <= buckets[index - 1]!),
      )
    )
      throw new Error("Invalid latency bucket bounds");
    this.buckets = buckets;
    this.counts = new Array(this.buckets.length + 1).fill(0);
  }

  public record(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0)
      throw new Error("Invalid duration");
    const totalMs = this.sumMs + durationMs;
    // 累加溢出会让后续平均值永久为 Infinity，须在更新任何计数前拒绝。
    if (!Number.isFinite(totalMs)) throw new Error("Invalid duration");
    this.totalCount++;
    this.sumMs = totalMs;

    let placed = false;
    for (let i = 0; i < this.buckets.length; i++) {
      if (durationMs <= this.buckets[i]!) {
        this.counts[i] = (this.counts[i] ?? 0) + 1;
        placed = true;
        break;
      }
    }
    if (!placed) {
      this.counts[this.counts.length - 1] = (this.counts.at(-1) ?? 0) + 1;
    }
  }

  public getStats() {
    return {
      totalCount: this.totalCount,
      averageMs: this.totalCount > 0 ? this.sumMs / this.totalCount : 0,
      buckets: this.buckets.map((b, i) => ({ le: b, count: this.counts[i] })),
      overflowCount: this.counts[this.counts.length - 1],
    };
  }
}
