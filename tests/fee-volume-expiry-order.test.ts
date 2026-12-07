import { describe, expect, it, spyOn } from "bun:test";
import {
  TieredFeeScheduler,
  type ClientVolumeRecord,
} from "../src/tiered-fee-scheduler.js";

// 只通过公开方法检验两版兼容；测试时钟不睡眠，结束后总是恢复。
function withClock(run: (set: (time: number) => void) => void): void {
  let observed = 1000;
  const clock = spyOn(Date, "now").mockImplementation(() => observed);
  try {
    run((time) => {
      observed = time;
    });
  } finally {
    clock.mockRestore();
  }
}

describe("fee volume expiry ordering compatibility", () => {
  it("fee_order_reclaims_expired_clients_after_renewing_the_oldest_at_capacity", () =>
    withClock((set) => {
      const scheduler = new TieredFeeScheduler({ epochTtlMs: 10 });
      for (let i = 0; i < 10_000; i++)
        scheduler.recordPayment(`client-${i}`, 1n);
      expect(() => scheduler.recordPayment("overflow", 1n)).toThrow(
        "Client capacity reached",
      );
      set(1005);
      expect(scheduler.recordPayment("CLIENT-0", 4n)).toMatchObject({
        cumulativeVolumeAtomic: 5n,
        txCount: 2,
      });
      set(1011);
      expect(scheduler.recordPayment("new-client", 7n)).toMatchObject({
        cumulativeVolumeAtomic: 7n,
        txCount: 1,
      });
      expect(
        scheduler.getClientRecord("client-0")?.cumulativeVolumeAtomic,
      ).toBe(5n);
      expect(scheduler.getClientRecord("client-9999")).toBeUndefined();
    }));

  it("fee_order_preserves_equal_times_and_the_strict_retention_boundary", () =>
    withClock((set) => {
      const scheduler = new TieredFeeScheduler({ epochTtlMs: 10 });
      scheduler.recordPayment("a", 1n);
      scheduler.recordPayment("b", 2n);
      set(1010);
      scheduler.recordPayment("c", 3n);
      expect(scheduler.getClientRecord("a")?.cumulativeVolumeAtomic).toBe(1n);
      expect(scheduler.getClientRecord("b")?.cumulativeVolumeAtomic).toBe(2n);
      set(1011);
      scheduler.recordPayment("d", 4n);
      expect(scheduler.getClientRecord("a")).toBeUndefined();
      expect(scheduler.getClientRecord("b")).toBeUndefined();
      expect(scheduler.getClientRecord("c")?.cumulativeVolumeAtomic).toBe(3n);
    }));

  it("fee_order_does_not_observe_or_mutate_an_invalid_payment", () =>
    withClock((set) => {
      const scheduler = new TieredFeeScheduler({ epochTtlMs: 10 });
      const first = scheduler.recordPayment("client", 1n);
      set(10_000);
      expect(() => scheduler.recordPayment("client", -1n)).toThrow(
        "Negative settled amount",
      );
      expect(() =>
        scheduler.recordPayment("other", 1 as unknown as bigint),
      ).toThrow("Settled amount must be a bigint");
      set(1001);
      expect(scheduler.getClientRecord("CLIENT")).toEqual(first);
      expect(scheduler.recordPayment("client", 0n)).toMatchObject({
        cumulativeVolumeAtomic: 1n,
        txCount: 2,
        lastUpdatedMs: 1001,
      });
    }));

  it("fee_order_keeps_owned_snapshots_and_clear_clock_semantics", () =>
    withClock((set) => {
      const scheduler = new TieredFeeScheduler();
      const snapshot = scheduler.recordPayment("Client", 1n);
      snapshot.cumulativeVolumeAtomic = 9_999_999_999n;
      snapshot.lastUpdatedMs = -1;
      expect(scheduler.getClientRecord("client")?.cumulativeVolumeAtomic).toBe(
        1n,
      );
      scheduler.clear();
      expect(scheduler.getClientRecord("client")).toBeUndefined();
      set(900);
      expect(scheduler.recordPayment("CLIENT", 2n)).toEqual({
        clientAddress: "client",
        cumulativeVolumeAtomic: 2n,
        txCount: 1,
        lastUpdatedMs: 1000,
      });
    }));

  it("fee_order_preserves_fractional_and_very_large_retention_arithmetic", () =>
    withClock((set) => {
      set(1000.25);
      const fractional = new TieredFeeScheduler({ epochTtlMs: 0.5 });
      fractional.recordPayment("a", 1n);
      set(1000.75);
      fractional.recordPayment("b", 2n);
      expect(fractional.getClientRecord("a")?.cumulativeVolumeAtomic).toBe(1n);
      set(1001);
      fractional.recordPayment("c", 3n);
      expect(fractional.getClientRecord("a")).toBeUndefined();
      expect(fractional.getClientRecord("b")?.cumulativeVolumeAtomic).toBe(2n);
      const huge = new TieredFeeScheduler({ epochTtlMs: Number.MAX_VALUE });
      huge.recordPayment("long-lived", 4n);
      set(Number.MAX_VALUE);
      huge.recordPayment("new", 5n);
      expect(huge.getClientRecord("long-lived")?.cumulativeVolumeAtomic).toBe(
        4n,
      );
    }));

  it("fee_order_keeps_volume_discounts_and_integer_rounding", () =>
    withClock((set) => {
      const scheduler = new TieredFeeScheduler({
        epochTtlMs: 10,
        tiers: [
          { name: "Base", minCumulativeVolumeAtomic: 0n, discountBps: 0 },
          { name: "Bulk", minCumulativeVolumeAtomic: 5n, discountBps: 500 },
        ],
      });
      scheduler.recordPayment("CLIENT", 5n);
      expect(scheduler.calculateFee("client", 501n)).toMatchObject({
        tierName: "Bulk",
        discountAtomic: 25n,
        finalAmountAtomic: 476n,
        cumulativeVolumeAtomic: 5n,
      });
      set(1011);
      expect(scheduler.calculateFee("CLIENT", 501n)).toMatchObject({
        tierName: "Base",
        discountAtomic: 0n,
        finalAmountAtomic: 501n,
        cumulativeVolumeAtomic: 0n,
      });
      expect(scheduler.recordPayment("client", 1n).txCount).toBe(1);
    }));

  it("fee_order_retains_validated_monotonic_time_after_invalid_clocks", () =>
    withClock((set) => {
      const scheduler = new TieredFeeScheduler({ epochTtlMs: 10 });
      scheduler.recordPayment("a", 1n);
      for (const invalid of [NaN, Infinity, -Infinity]) {
        set(invalid);
        expect(() => scheduler.recordPayment("b", 1n)).toThrow(
          "Invalid fee scheduler clock",
        );
      }
      set(900);
      expect(scheduler.recordPayment("b", 2n).lastUpdatedMs).toBe(1000);
      set(1011);
      scheduler.recordPayment("c", 3n);
      expect(scheduler.getClientRecord("a")).toBeUndefined();
      expect(scheduler.getClientRecord("b")).toBeUndefined();
    }));

  it("fee_order_matches_a_full_scan_public_model_for_6144_actions", () =>
    withClock((set) => {
      for (const seed of [1, 0x1a2b3c4d, 0xdeadbeef]) {
        let random = seed >>> 0;
        const next = () => {
          random ^= random << 13;
          random ^= random >>> 17;
          random ^= random << 5;
          return random >>> 0;
        };
        let observed = 1000;
        let highWater = -Infinity;
        const records = new Map<string, ClientVolumeRecord>();
        const scheduler = new TieredFeeScheduler({
          epochTtlMs: 10,
          tiers: [
            { name: "Base", minCumulativeVolumeAtomic: 0n, discountBps: 0 },
            { name: "Bulk", minCumulativeVolumeAtomic: 10n, discountBps: 500 },
          ],
        });
        const now = () => (highWater = Math.max(highWater, observed));
        // 参考模型始终全表清理；不复制待优化的顺序或提前停止算法。
        const active = (key: string) => {
          const time = now();
          const record = records.get(key);
          if (record && time - record.lastUpdatedMs > 10) {
            records.delete(key);
            return undefined;
          }
          return record;
        };
        for (let step = 0; step < 2048; step++) {
          observed += [0, 1, 8, -3, 21][next() % 5]!;
          set(observed);
          const key = `client-${next() % 32}`;
          const action = next() % 5;
          if (action < 2) {
            const value = BigInt(next() % 5);
            const time = now();
            for (const [id, record] of records)
              if (time - record.lastUpdatedMs > 10) records.delete(id);
            const old = records.get(key);
            const expected = {
              clientAddress: key,
              cumulativeVolumeAtomic:
                (old?.cumulativeVolumeAtomic ?? 0n) + value,
              txCount: (old?.txCount ?? 0) + 1,
              lastUpdatedMs: time,
            };
            records.set(key, expected);
            expect(scheduler.recordPayment(key.toUpperCase(), value)).toEqual(
              expected,
            );
          } else if (action === 2) {
            expect(scheduler.getClientRecord(key.toUpperCase())).toEqual(
              active(key),
            );
          } else if (action === 3) {
            const cumulative = active(key)?.cumulativeVolumeAtomic ?? 0n;
            const bps = cumulative >= 10n ? 500 : 0;
            const discount = (501n * BigInt(bps)) / 10_000n;
            expect(scheduler.calculateFee(key, 501n)).toEqual({
              clientAddress: key,
              tierName: bps ? "Bulk" : "Base",
              baseAmountAtomic: 501n,
              discountBps: bps,
              discountAtomic: discount,
              finalAmountAtomic: 501n - discount,
              cumulativeVolumeAtomic: cumulative,
            });
          } else {
            records.clear();
            scheduler.clear();
          }
        }
      }
    }));
});
