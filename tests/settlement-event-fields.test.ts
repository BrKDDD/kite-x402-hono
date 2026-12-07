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

test("typed prototype getters deliver their declared settlement fields", () => {
  class DomainSettlement implements SettlementEvent {
    get payer() {
      return "fixture-payer";
    }
    get amount() {
      return 9007199254740993n;
    }
    get txHash() {
      return "fixture-tx";
    }
  }
  const input = new DomainSettlement();
  const bus = new SettlementBus();
  const events = collect(bus);
  expect(bus.emitSettlement(input)).toBe(true);
  expect(events).toEqual([
    { payer: "fixture-payer", amount: 9007199254740993n, txHash: "fixture-tx" },
  ]);
  expect(events[0]).not.toBe(input);
  expect(Object.isFrozen(events[0])).toBe(true);
});

test("nonenumerable own settlement fields remain valid input", () => {
  const input = Object.defineProperties({} as SettlementEvent, {
    payer: { value: "fixture-payer" },
    amount: { value: "9007199254740993" },
    txHash: { value: "fixture-tx" },
  });
  const bus = new SettlementBus();
  const events = collect(bus);
  expect(bus.emitSettlement(input)).toBe(true);
  expect(events).toEqual([
    {
      payer: "fixture-payer",
      amount: "9007199254740993",
      txHash: "fixture-tx",
    },
  ]);
});

test("an inherited changing getter is read once before validation and delivery", () => {
  let reads = 0;
  class DomainSettlement implements SettlementEvent {
    payer = "fixture-payer";
    txHash = "fixture-tx";
    get amount() {
      reads++;
      return reads === 1 ? 7n : -1n;
    }
  }
  const bus = new SettlementBus();
  const events = collect(bus);
  expect(bus.emitSettlement(new DomainSettlement())).toBe(true);
  expect(events[0]?.amount).toBe(7n);
  expect(reads).toBe(1);
});

test("enumerable getter snapshots and existing extra fields stay unchanged", () => {
  let reads = 0;
  const input = {
    payer: "fixture-payer",
    txHash: "fixture-tx",
    fixtureTag: "preserved-extra",
    get amount() {
      reads++;
      return reads === 1 ? 7n : -1n;
    },
  };
  const bus = new SettlementBus();
  const events = collect(bus);
  expect(bus.emitSettlement(input)).toBe(true);
  const expected = {
    payer: "fixture-payer",
    txHash: "fixture-tx",
    amount: 7n,
    fixtureTag: "preserved-extra",
  };
  expect(events[0]).toEqual(expected);
  expect(reads).toBe(1);
  expect(Object.isFrozen(events[0])).toBe(true);
});

test("invalid inherited amounts never notify settlement listeners", () => {
  class DomainSettlement implements SettlementEvent {
    payer = "fixture-payer";
    txHash = "fixture-tx";
    get amount() {
      return -1n;
    }
  }
  const bus = new SettlementBus();
  const events = collect(bus);
  expect(() => bus.emitSettlement(new DomainSettlement())).toThrow(
    "Invalid settlement event",
  );
  expect(events).toEqual([]);
});

test("an invalid own field cannot fall back to a valid inherited value", () => {
  const input = Object.create({
    payer: "fixture-payer",
    amount: 7n,
    txHash: "fixture-tx",
  }) as SettlementEvent;
  // 自有字段即使不可枚举，也按正常属性查找遮蔽原型；不能用合法原型值替换它。
  Object.defineProperty(input, "amount", { value: undefined });
  const bus = new SettlementBus();
  const events = collect(bus);
  expect(() => bus.emitSettlement(input)).toThrow("Invalid settlement event");
  expect(events).toEqual([]);
});
