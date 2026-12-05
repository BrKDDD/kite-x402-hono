import { expect, spyOn, test } from "bun:test";
import { CachedReadinessProbe } from "../src/index.js";

test("the checkedAt timestamp can move while the cached readiness TTL uses elapsed time", () => {
  let wallTime = 10_000;
  let elapsedMs = 100;
  const wall = spyOn(Date, "now").mockImplementation(() => wallTime);
  const elapsed = spyOn(performance, "now").mockImplementation(() => elapsedMs);
  try {
    const probe = new CachedReadinessProbe(250);
    expect(probe.recordStatus(true, { database: true }).checkedAt).toBe(10_000);
    wallTime = 80_000;
    elapsedMs = 349;
    expect(probe.getCachedOrStale()?.checkedAt).toBe(10_000);
    wallTime = 1_000;
    elapsedMs = 350;
    expect(probe.getCachedOrStale()).toBeNull();
    expect(probe.recordStatus(false, { database: false }).checkedAt).toBe(
      1_000,
    );
    elapsedMs = 599;
    expect(probe.getCachedOrStale()?.ready).toBe(false);
    elapsedMs = 600;
    expect(probe.getCachedOrStale()).toBeNull();
  } finally {
    wall.mockRestore();
    elapsed.mockRestore();
  }
});
