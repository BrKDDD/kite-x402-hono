import { expect, spyOn, test } from "bun:test";
import { CachedReadinessProbe } from "../src/index.js";

// JavaScript调用方的详情可能无法复制；拒绝更新后仍须能读取原快照。
const uncloneableDetails = () =>
  ({ database: () => true }) as unknown as Record<string, boolean>;

test("a rejected first update leaves an empty readiness cache", () => {
  const probe = new CachedReadinessProbe();
  expect(() => probe.recordStatus(true, uncloneableDetails())).toThrow();
  expect(probe.getCachedOrStale()).toBeNull();
});

test("a rejected replacement preserves the last readable readiness result", () => {
  const probe = new CachedReadinessProbe();
  const previous = probe.recordStatus(false, { database: false });
  expect(() => probe.recordStatus(true, uncloneableDetails())).toThrow();
  expect(probe.getCachedOrStale()).toEqual(previous);
  expect(probe.recordStatus(true, { database: true }).ready).toBe(true);
  expect(probe.getCachedOrStale()?.details).toEqual({ database: true });
});

test("a failed update neither renews nor revives the previous TTL", () => {
  let elapsedMs = 100;
  const clock = spyOn(performance, "now").mockImplementation(() => elapsedMs);
  try {
    const probe = new CachedReadinessProbe(250);
    const previous = probe.recordStatus(true, { database: true });
    elapsedMs = 300;
    expect(() => probe.recordStatus(false, uncloneableDetails())).toThrow();
    expect(probe.getCachedOrStale()).toEqual(previous);
    elapsedMs = 350;
    expect(probe.getCachedOrStale()).toBeNull();
    expect(() => probe.recordStatus(false, uncloneableDetails())).toThrow();
    expect(probe.getCachedOrStale()).toBeNull();
  } finally {
    clock.mockRestore();
  }
});

test("valid returned and read snapshots remain independent of caller mutations", () => {
  const probe = new CachedReadinessProbe();
  const details = { database: true };
  const result = probe.recordStatus(true, details);
  details.database = false;
  result.ready = false;
  result.details.database = false;
  const cached = probe.getCachedOrStale();
  expect(cached?.ready).toBe(true);
  expect(cached?.details.database).toBe(true);
  cached!.details.database = false;
  expect(probe.getCachedOrStale()?.details.database).toBe(true);
});
