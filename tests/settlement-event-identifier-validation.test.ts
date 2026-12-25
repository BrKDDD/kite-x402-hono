import { expect, test } from "bun:test";
import {
  SettlementBus,
  type SettlementEvent,
} from "../src/events/settlement-bus.js";

function collect(bus: SettlementBus): SettlementEvent[] {
  const events: SettlementEvent[] = [];
  bus.on("settlement", (event: SettlementEvent) => events.push(event));
  return events;
}

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

const whitespaceOnly = [" ", "   ", "\t", "\n", "\u00a0"] as const;
const padded = [" payer", "payer ", "\tpayer", "payer\n"] as const;

test("whitespace-only payer and txHash values are rejected before any listener runs", () => {
  for (const value of whitespaceOnly) {
    for (const field of ["payer", "txHash"] as const) {
      const bus = new SettlementBus();
      const events = collect(bus);
      const event = {
        payer: "fixture-payer",
        txHash: "fixture-tx",
        amount: 1n,
        [field]: value,
      } as SettlementEvent;
      const error = captureError(() => bus.emitSettlement(event));
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(TypeError);
      expect((error as Error).message).toBe("Invalid settlement event");
      expect(events).toEqual([]);
    }
  }
});

test("leading and trailing whitespace in payer or txHash is rejected", () => {
  for (const value of padded) {
    for (const field of ["payer", "txHash"] as const) {
      const bus = new SettlementBus();
      const events = collect(bus);
      const event = {
        payer: "fixture-payer",
        txHash: "fixture-tx",
        amount: "7",
        [field]: value,
      } as SettlementEvent;
      expect(() => bus.emitSettlement(event)).toThrow(
        "Invalid settlement event",
      );
      expect(events).toEqual([]);
    }
  }
});

test("internal spaces in identifiers remain accepted and emitted", () => {
  const bus = new SettlementBus();
  const events = collect(bus);
  expect(
    bus.emitSettlement({
      payer: "payer one",
      txHash: "tx 1",
      amount: 1n,
    }),
  ).toBe(true);
  expect(events).toEqual([{ payer: "payer one", txHash: "tx 1", amount: 1n }]);
});

test("nullish and non-object events use the validation error, not TypeError", () => {
  for (const value of [
    null,
    undefined,
    17,
    true,
    "event",
    1n,
    Symbol("event"),
    () => undefined,
  ]) {
    const bus = new SettlementBus();
    const events = collect(bus);
    const error = captureError(() =>
      bus.emitSettlement(value as unknown as SettlementEvent),
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe("Invalid settlement event");
    expect(events).toEqual([]);
  }
});
