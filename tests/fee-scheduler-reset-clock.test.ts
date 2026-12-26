import { expect, spyOn, test } from "bun:test";
import { ResponseCacheStore } from "../src/response-caching.js";
import { TieredFeeScheduler } from "../src/tiered-fee-scheduler.js";

test("new volume expires on schedule after clearing a scheduler following a clock correction", () => {
  const scheduler = new TieredFeeScheduler({ epochTtlMs: 10 });
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  try {
    scheduler.recordPayment("alice", 50_000_000n);
    clock.mockReturnValue(100);
    scheduler.clear({ resetClock: true });
    expect(scheduler.getClientRecord("alice")).toBeUndefined();

    const record = scheduler.recordPayment("bob", 10_000_000n);
    expect(record.lastUpdatedMs).toBe(100);

    clock.mockReturnValue(110);
    expect(scheduler.calculateFee("bob", 1000n).tierName).toBe("Bronze");
    clock.mockReturnValue(111);
    expect(scheduler.calculateFee("bob", 1000n).tierName).toBe("Standard");
    expect(scheduler.getClientRecord("bob")).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});

test("a cleared response cache can start its expiry clock from a corrected time", () => {
  const cache = new ResponseCacheStore({ defaultTtlSeconds: 0.01 });
  const clock = spyOn(Date, "now").mockReturnValue(1000);
  try {
    cache.set("old", "old response", 200);
    clock.mockReturnValue(100);
    cache.clear({ resetClock: true });
    expect(cache.get("old")).toBeNull();

    expect(cache.set("new", "new response", 200).createdAt).toBe(100);
    clock.mockReturnValue(110);
    expect(cache.get("new")?.body).toBe("new response");
    clock.mockReturnValue(111);
    expect(cache.get("new")).toBeNull();
  } finally {
    clock.mockRestore();
  }
});
