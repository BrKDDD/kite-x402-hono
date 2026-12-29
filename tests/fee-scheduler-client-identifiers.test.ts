import { expect, test } from "bun:test";
import { TieredFeeScheduler } from "../src/tiered-fee-scheduler.js";

const nonStrings: unknown[] = [
  null,
  undefined,
  123,
  1n,
  true,
  Symbol("0xabc"),
  ["0xabc"],
  { toLowerCase: () => "0xabc" },
  new String("0xabc"),
];

test("recordPayment rejects non-string and padded client addresses without changing volume", () => {
  const scheduler = new TieredFeeScheduler();
  const before = scheduler.recordPayment("0xAbC", 50_000_000n);

  for (const value of nonStrings) {
    expect(() =>
      scheduler.recordPayment(value as string, 1_000_000_000n),
    ).toThrow();
  }
  for (const value of [" 0xabc", "0xabc ", " 0xabc ", "\t0xabc", "   "]) {
    expect(() => scheduler.recordPayment(value, 1_000_000_000n)).toThrow(
      "Invalid client address",
    );
  }

  expect(scheduler.getClientRecord("0xabc")).toEqual(before);
  expect(scheduler.calculateFee("0xabc", 1000n).tierName).toBe("Silver");
});

test("boxed strings and custom toLowerCase objects cannot credit another client", () => {
  const scheduler = new TieredFeeScheduler();
  scheduler.recordPayment("0xabc", 10_000_000n);

  expect(() =>
    scheduler.recordPayment(
      new String("0xABC") as unknown as string,
      40_000_000n,
    ),
  ).toThrow("Client address must be a string");
  expect(() =>
    scheduler.recordPayment(
      { toLowerCase: () => "0xabc" } as unknown as string,
      40_000_000n,
    ),
  ).toThrow("Client address must be a string");

  expect(scheduler.getClientRecord("0xabc")?.cumulativeVolumeAtomic).toBe(
    10_000_000n,
  );
  expect(scheduler.getClientRecord("0xabc")?.txCount).toBe(1);
});

test("calculateFee rejects non-string and padded clients instead of applying a split discount", () => {
  const scheduler = new TieredFeeScheduler();
  scheduler.recordPayment("0xabc", 50_000_000n);
  scheduler.recordPayment("padded-holder", 1n);

  for (const value of nonStrings) {
    expect(() => scheduler.calculateFee(value as string, 1000n)).toThrow();
  }
  expect(() => scheduler.calculateFee(" 0xabc ", 1000n)).toThrow(
    "Invalid client address",
  );
  expect(() => scheduler.calculateFee("", 1000n)).toThrow("Missing client");
  expect(() =>
    scheduler.calculateFee(null as unknown as string, 1000n),
  ).toThrow("Missing client");

  const fee = scheduler.calculateFee("0xABC", 1000n);
  expect(fee.clientAddress).toBe("0xabc");
  expect(fee.tierName).toBe("Silver");
  expect(fee.cumulativeVolumeAtomic).toBe(50_000_000n);
});

test("getClientRecord treats non-string and padded lookups as no match", () => {
  const scheduler = new TieredFeeScheduler();
  const stored = scheduler.recordPayment("0xabc", 10_000_000n);

  for (const value of nonStrings) {
    expect(scheduler.getClientRecord(value as string)).toBeUndefined();
  }
  expect(scheduler.getClientRecord(" 0xabc ")).toBeUndefined();
  expect(scheduler.getClientRecord("")).toBeUndefined();
  expect(scheduler.getClientRecord("0xABC")).toEqual(stored);
});

test("case folding still merges the same primitive client address", () => {
  const scheduler = new TieredFeeScheduler();
  scheduler.recordPayment("Alice", 10_000_000n);
  const updated = scheduler.recordPayment("ALICE", 1n);
  expect(updated.cumulativeVolumeAtomic).toBe(10_000_001n);
  expect(updated.txCount).toBe(2);
  expect(scheduler.getClientRecord("alice")?.txCount).toBe(2);
});
