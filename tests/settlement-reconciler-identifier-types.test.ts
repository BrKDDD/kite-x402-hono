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

function capture(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("SettlementReconciler.record receipt shape", () => {
  const invalidReceipts: [string, unknown][] = [
    ["null", null],
    ["a number", 5],
    ["a string", "0x1111"],
    ["a boolean", true],
    ["a bigint", 1n],
    ["a symbol", Symbol("receipt")],
    ["a function", () => receipt("0x3333")],
  ];

  for (const [label, value] of invalidReceipts) {
    test("rejects " + label + " with Invalid settlement receipt", () => {
      const store = new SettlementReconciler(2, "eip155:2368");
      store.record(receipt("0x1111"));
      store.record(receipt("0x2222", { payer: "0xCCCC", success: false }));
      const before = store.getSummary();
      const caught = capture(() =>
        store.record(value as unknown as SettlementReceipt),
      );
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toBe("Invalid settlement receipt");
      // State, summary and FIFO order are untouched, so nothing was evicted.
      expect(store.size()).toBe(2);
      expect(store.getSummary()).toEqual(before);
      expect(store.query().map((r) => r.txHash)).toEqual(["0x1111", "0x2222"]);
      store.record(receipt("0x3333"));
      expect(store.query().map((r) => r.txHash)).toEqual(["0x2222", "0x3333"]);
    });
  }

  test("a null receipt does not bind the network of an empty reconciler", () => {
    const store = new SettlementReconciler();
    expect(() => store.record(null as unknown as SettlementReceipt)).toThrow(
      "Invalid settlement receipt",
    );
    store.record(receipt("0x1111", { network: "eip155:2366" }));
    expect(store.size()).toBe(1);
    expect(store.getByTxHash("0x1111")?.network).toBe("eip155:2366");
  });
});

describe("SettlementReconciler.record errorReason types", () => {
  const invalidReasons: [string, unknown][] = [
    ["number", 5],
    ["boolean", false],
    ["null", null],
    ["object", { reason: "x" }],
    ["array", ["x"]],
    ["symbol", Symbol("x")],
    ["bigint", 1n],
    ["boxed String", new String("insufficient_balance")],
  ];

  for (const [label, value] of invalidReasons) {
    test("rejects " + label + " errorReason with a validation error", () => {
      const store = new SettlementReconciler(2, "eip155:2368");
      store.record(receipt("0x1111"));
      store.record(receipt("0x2222", { success: false, errorReason: "old" }));
      const before = store.getSummary();
      const caught = capture(() =>
        store.record(receipt("0x3333", { success: false, errorReason: value })),
      );
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toBe("Invalid settlement error reason");
      expect(store.size()).toBe(2);
      expect(store.getSummary()).toEqual(before);
      expect(store.getByTxHash("0x3333")).toBeUndefined();
      expect(store.query().map((r) => r.txHash)).toEqual(["0x1111", "0x2222"]);
      expect(store.getByTxHash("0x2222")?.errorReason).toBe("old");
    });
  }

  test("stores string errorReason values and omits undefined", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    store.record(receipt("0x1111", { success: false, errorReason: "timeout" }));
    store.record(receipt("0x2222", { success: false, errorReason: "" }));
    store.record(receipt("0x3333", { errorReason: undefined }));
    expect(store.getByTxHash("0x1111")?.errorReason).toBe("timeout");
    expect(store.getByTxHash("0x2222")?.errorReason).toBe("");
    expect("errorReason" in store.getByTxHash("0x3333")!).toBe(false);
  });

  test("reads a stateful errorReason getter once", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    let reads = 0;
    const stateful = receipt("0x4444", { success: false });
    Object.defineProperty(stateful, "errorReason", {
      enumerable: true,
      get() {
        reads++;
        return reads === 1 ? "first" : 42;
      },
    });
    store.record(stateful);
    expect(reads).toBe(1);
    expect(store.getByTxHash("0x4444")?.errorReason).toBe("first");
  });

  test("validates the first observed value of a stateful errorReason getter", () => {
    const store = new SettlementReconciler(10, "eip155:2368");
    let reads = 0;
    const stateful = receipt("0x5555", { success: false });
    Object.defineProperty(stateful, "errorReason", {
      enumerable: true,
      get() {
        reads++;
        return reads === 1 ? 42 : "later";
      },
    });
    expect(() => store.record(stateful)).toThrow(
      "Invalid settlement error reason",
    );
    expect(reads).toBe(1);
    expect(store.size()).toBe(0);
  });
});

describe("SettlementReconciler.query filter shape", () => {
  const invalidFilters: [string, unknown][] = [
    ["an empty array", []],
    ["an array of payer filters", [{ payer: "0xAAAA" }]],
    ["null", null],
    ["a number", 1],
    ["a string", "payer"],
    ["a boolean", true],
    ["a bigint", 1n],
    ["a symbol", Symbol("filter")],
  ];

  for (const [label, value] of invalidFilters) {
    test("rejects " + label + " with Invalid settlement query", () => {
      const store = seeded();
      const caught = capture(() => store.query(value as never));
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toBe("Invalid settlement query");
      expect(store.size()).toBe(2);
    });
  }

  test("still treats omitted or undefined filters as no filter", () => {
    const store = seeded();
    expect(store.query()).toHaveLength(2);
    expect(store.query(undefined)).toHaveLength(2);
    expect(store.query({})).toHaveLength(2);
  });
});

describe("SettlementReconciler.query success filter types", () => {
  const invalidSuccess: [string, unknown][] = [
    ["string true", "true"],
    ["string false", "false"],
    ["number 1", 1],
    ["number 0", 0],
    ["null", null],
    ["boxed Boolean true", new Boolean(true)],
    ["boxed Boolean false", new Boolean(false)],
    ["object", {}],
    ["symbol", Symbol("success")],
  ];

  for (const [label, value] of invalidSuccess) {
    test("rejects " + label + " with Invalid query success filter", () => {
      const store = seeded();
      store.record(receipt("0x3333", { success: false }));
      const caught = capture(() => store.query({ success: value as boolean }));
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as Error).message).toBe("Invalid query success filter");
    });
  }

  test("keeps boolean success filters and combines them with other fields", () => {
    const store = seeded();
    store.record(receipt("0x3333", { success: false }));
    expect(store.query({ success: true }).map((r) => r.txHash)).toEqual([
      "0x1111",
      "0x2222",
    ]);
    expect(store.query({ success: false }).map((r) => r.txHash)).toEqual([
      "0x3333",
    ]);
    expect(store.query({ success: undefined } as never)).toHaveLength(3);
    expect(store.query({ success: true, payer: "0xCCCC" })).toHaveLength(1);
    expect(store.query({ success: true, limit: 1 })).toHaveLength(1);
  });

  test("validates the single observed value of a stateful success getter", () => {
    const store = seeded();
    let reads = 0;
    const filter = {
      get success(): boolean {
        reads++;
        return (reads === 1 ? "true" : true) as unknown as boolean;
      },
    };
    expect(() => store.query(filter)).toThrow("Invalid query success filter");
    expect(reads).toBe(1);

    let reads2 = 0;
    const filter2 = {
      get success(): boolean {
        reads2++;
        return reads2 === 1 ? true : ("false" as unknown as boolean);
      },
    };
    expect(store.query(filter2)).toHaveLength(2);
    expect(reads2).toBe(1);
  });
});
