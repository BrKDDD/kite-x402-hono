import { describe, expect, test } from "bun:test";
import {
  SettlementReconciler,
  type SettlementReceipt,
} from "../src/settlement-reconciler.js";

const receipt = (
  txHash: string,
  overrides: Partial<Record<keyof SettlementReceipt, unknown>> = {},
): SettlementReceipt =>
  ({
    txHash,
    payer: "0xAAAA",
    payTo: "0xBBBB",
    amount: "100",
    network: "eip155:2368",
    timestamp: 1,
    success: true,
    ...overrides,
  }) as SettlementReceipt;

// JavaScript callers (or decoded JSON) can bypass the TypeScript field types.
const nonStrings: unknown[] = [
  5,
  0,
  5n,
  true,
  {},
  [],
  Symbol("id"),
  new String("0xabc"),
];

function seeded(): SettlementReconciler {
  const store = new SettlementReconciler(10, "eip155:2368");
  store.record(receipt("0x1111"));
  store.record(receipt("0x2222", { payer: "0xCCCC" }));
  return store;
}

describe("SettlementReconciler.record identifier types", () => {
  for (const field of ["txHash", "payer", "payTo", "network"] as const) {
    test("rejects non-string " + field + " with a validation error", () => {
      for (const value of [...nonStrings, undefined, null]) {
        const store = seeded();
        const before = store.getSummary();
        let caught: unknown;
        try {
          store.record(receipt("0x3333", { [field]: value }));
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(caught).not.toBeInstanceOf(TypeError);
        // A rejected receipt must not be indexed, counted or evict anything.
        expect(store.size()).toBe(2);
        expect(store.getSummary()).toEqual(before);
        expect(store.getByTxHash("0x3333")).toBeUndefined();
      }
    });
  }

  test("a rejected non-string receipt does not bind the network of an empty reconciler", () => {
    const store = new SettlementReconciler();
    expect(() =>
      store.record(receipt("0x1111", { network: new String("eip155:2366") })),
    ).toThrow("Invalid settlement network");
    store.record(receipt("0x2222", { network: "eip155:2368" }));
    expect(store.size()).toBe(1);
  });

  test("a rejected non-string receipt does not evict at capacity", () => {
    const store = new SettlementReconciler(1, "eip155:2368");
    store.record(receipt("0x1111"));
    expect(() => store.record(receipt("0x2222", { payer: 5 }))).toThrow(
      "Invalid settlement payer",
    );
    expect(store.getByTxHash("0x1111")).toBeDefined();
    expect(store.size()).toBe(1);
  });

  test("keeps the existing messages for empty string identifiers", () => {
    const store = new SettlementReconciler();
    expect(() => store.record(receipt(""))).toThrow(
      "Missing transaction hash in settlement receipt",
    );
    expect(() => store.record(receipt("0x1", { network: "" }))).toThrow(
      "Invalid settlement network",
    );
    expect(() =>
      store.record(receipt("0x1", { network: " eip155:2368" })),
    ).toThrow("Invalid settlement network");
  });

  test("still accepts primitive string identifiers, including an empty payer", () => {
    const store = new SettlementReconciler();
    store.record(receipt("0x1111", { payer: "" }));
    store.record(receipt("0xABCD", { payer: "0xaaaa" }));
    expect(store.size()).toBe(2);
    expect(store.getByPayer("0xAAAA").map((r) => r.txHash)).toEqual(["0xABCD"]);
    expect(store.getByTxHash("0xabcd")?.txHash).toBe("0xABCD");
  });
});

describe("SettlementReconciler lookups with non-string identifiers", () => {
  test("getByTxHash and getByPayer report no match instead of throwing", () => {
    const store = seeded();
    for (const value of [...nonStrings, undefined, null]) {
      expect(store.getByTxHash(value as string)).toBeUndefined();
      expect(store.getByPayer(value as string)).toEqual([]);
    }
    expect(store.getByTxHash("0x1111")?.payer).toBe("0xAAAA");
    expect(store.getByPayer("0xcccc")).toHaveLength(1);
  });

  test("query rejects a non-string payer filter instead of widening to all receipts", () => {
    const store = seeded();
    for (const value of nonStrings) {
      expect(() => store.query({ payer: value as string })).toThrow(
        "Invalid query payer",
      );
    }
    expect(store.query({ payer: "0xAAAA" })).toHaveLength(1);
    expect(store.query({ payer: "" })).toHaveLength(2);
    // null keeps its existing meaning of "no payer filter".
    expect(store.query({ payer: null as unknown as string })).toHaveLength(2);
    expect(store.query({})).toHaveLength(2);
  });
});

describe("SettlementReconciler constructor network", () => {
  const invalidNetworks: [string, unknown][] = [
    ["number", 2366],
    ["zero", 0],
    ["object", {}],
    ["boolean", true],
    ["false", false],
    ["null", null],
    ["symbol", Symbol("eip155:2366")],
    ["boxed String", new String("eip155:2366")],
    ["whitespace-padded string", " eip155:2366"],
    ["trailing whitespace", "eip155:2366 "],
    ["whitespace-only string", " "],
    ["empty string", ""],
    [
      "self-trimming object",
      {
        trim() {
          return this;
        },
      },
    ],
  ];

  for (const [label, network] of invalidNetworks) {
    test("rejects " + label + " with Invalid settlement network", () => {
      let caught: unknown;
      try {
        new SettlementReconciler(10, network as string);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toBe("Invalid settlement network");
    });
  }

  test("accepts a primitive string network and records matching receipts", () => {
    const store = new SettlementReconciler(10, "eip155:2366");
    store.record(receipt("0x1111", { network: "eip155:2366" }));
    expect(store.size()).toBe(1);
    expect(store.getByTxHash("0x1111")?.network).toBe("eip155:2366");
    expect(() =>
      store.record(receipt("0x2222", { network: "eip155:2368" })),
    ).toThrow("Settlement network does not match this reconciler");
    expect(store.size()).toBe(1);
  });

  test("still binds an omitted network from the first accepted receipt", () => {
    const store = new SettlementReconciler(10);
    store.record(receipt("0x1111"));
    expect(store.getByTxHash("0x1111")?.network).toBe("eip155:2368");
    expect(() =>
      store.record(receipt("0x2222", { network: "eip155:2366" })),
    ).toThrow("Settlement network does not match this reconciler");
    expect(store.size()).toBe(1);
  });
});
