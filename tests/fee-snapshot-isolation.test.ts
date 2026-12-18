import { expect, test } from "bun:test";
import { TieredFeeScheduler } from "../src/tiered-fee-scheduler.js";

test("returned payment and query records cannot change later fee decisions", () => {
  const scheduler = new TieredFeeScheduler();
  const written = scheduler.recordPayment("PAYER", 1n);
  written.cumulativeVolumeAtomic = 1_000_000_000n;
  written.txCount = 999;
  expect(scheduler.calculateFee("payer", 10000n).tierName).toBe("Standard");
  const read = scheduler.getClientRecord("payer")!;
  read.cumulativeVolumeAtomic = 1_000_000_000n;
  read.lastUpdatedMs = 0;
  expect(scheduler.getClientRecord("payer")).toMatchObject({
    cumulativeVolumeAtomic: 1n,
    txCount: 1,
  });
  expect(scheduler.calculateFee("payer", 10000n).finalAmountAtomic).toBe(
    10000n,
  );
  expect(scheduler.getClientRecord("missing")).toBeUndefined();
});

test("tier configuration is copied before callers can mutate it", () => {
  const tiers = [
    { name: "Paid", minCumulativeVolumeAtomic: 10n, discountBps: 500 },
  ];
  const scheduler = new TieredFeeScheduler({ tiers });
  tiers[0]!.minCumulativeVolumeAtomic = 0n;
  tiers[0]!.discountBps = 10000;
  tiers[0]!.name = "changed";
  expect(scheduler.calculateFee("payer", 10000n).finalAmountAtomic).toBe(
    10000n,
  );
  scheduler.recordPayment("payer", 10n);
  expect(scheduler.calculateFee("payer", 10000n)).toMatchObject({
    tierName: "Paid",
    finalAmountAtomic: 9500n,
  });
});

test("class-backed fee tiers retain their declared values at construction", () => {
  let discount = 500;
  const reads = { name: 0, minCumulativeVolumeAtomic: 0, discountBps: 0 };
  class PartnerTier {
    get name() {
      reads.name++;
      return "Partner";
    }
    get minCumulativeVolumeAtomic() {
      reads.minCumulativeVolumeAtomic++;
      return 10n;
    }
    get discountBps() {
      reads.discountBps++;
      return discount;
    }
  }

  const tier = Object.defineProperty(new PartnerTier(), "metadata", {
    enumerable: true,
    get() {
      throw new Error("Unexpected read of tier metadata");
    },
  });
  const scheduler = new TieredFeeScheduler({ tiers: [tier] });
  const once = { name: 1, minCumulativeVolumeAtomic: 1, discountBps: 1 };
  expect(reads).toEqual(once);
  discount = 1000;
  expect(scheduler.calculateFee("payer", 10000n).tierName).toBe("Standard");
  scheduler.recordPayment("payer", 10n);
  expect(scheduler.calculateFee("payer", 10000n)).toMatchObject({
    tierName: "Partner",
    discountBps: 500,
    finalAmountAtomic: 9500n,
  });
  expect(reads).toEqual(once);
});

test.each([
  // Deliberately invalid runtime input from an untyped consumer.
  { label: "number threshold", threshold: 10 as unknown as bigint, bps: 500 },
  { label: "negative threshold", threshold: -1n, bps: 500 },
  { label: "discount above 100%", threshold: 10n, bps: 10001 },
  { label: "fractional discount", threshold: 10n, bps: 0.5 },
])("rejects a getter-backed tier with a $label", ({ threshold, bps }) => {
  class InvalidTier {
    name = "Partner";
    get minCumulativeVolumeAtomic() {
      return threshold;
    }
    get discountBps() {
      return bps;
    }
  }
  expect(() => new TieredFeeScheduler({ tiers: [new InvalidTier()] })).toThrow(
    "Invalid fee tier",
  );
});
