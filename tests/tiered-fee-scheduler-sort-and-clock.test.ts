import { expect, spyOn, test } from "bun:test";
import { TieredFeeScheduler } from "../src/tiered-fee-scheduler.js";

test("equal-threshold tiers preserve caller definition order instead of reversing", () => {
  const scheduler = new TieredFeeScheduler({
    tiers: [
      { name: "Low", minCumulativeVolumeAtomic: 0n, discountBps: 0 },
      { name: "Eq1", minCumulativeVolumeAtomic: 100n, discountBps: 500 },
      { name: "Eq2", minCumulativeVolumeAtomic: 100n, discountBps: 1000 },
      { name: "Eq3", minCumulativeVolumeAtomic: 100n, discountBps: 1500 },
      { name: "High", minCumulativeVolumeAtomic: 200n, discountBps: 2000 },
    ],
  });

  scheduler.recordPayment("alice", 100n);
  expect(scheduler.calculateFee("alice", 10_000n).tierName).toBe("Eq1");
});

test("clock rollback cannot revive expired tier discounts and NaN clocks fail closed", () => {
  const scheduler = new TieredFeeScheduler({ epochTtlMs: 10 });
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  try {
    scheduler.recordPayment("alice", 1_000_000_000n);

    clock.mockReturnValue(1011);
    expect(scheduler.calculateFee("alice", 10_000n).tierName).toBe("Standard");
    expect(scheduler.getClientRecord("alice")).toBeUndefined();

    // Rolling the clock backwards must never re-activate the expired VIP record.
    clock.mockReturnValue(1005);
    expect(scheduler.calculateFee("alice", 10_000n).tierName).toBe("Standard");
    expect(scheduler.getClientRecord("alice")).toBeUndefined();

    clock.mockReturnValue(Number.NaN);
    expect(() => scheduler.recordPayment("bob", 100n)).toThrow(
      "Invalid fee scheduler clock",
    );
    expect(() => scheduler.calculateFee("bob", 100n)).toThrow(
      "Invalid fee scheduler clock",
    );
    expect(() => scheduler.getClientRecord("bob")).toThrow(
      "Invalid fee scheduler clock",
    );

    clock.mockReturnValue(2000);
    expect(scheduler.getClientRecord("bob")).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});
