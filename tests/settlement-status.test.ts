import { expect, test } from "bun:test";
import {
  SettlementReconciler,
  type SettlementReceipt,
} from "../src/settlement-reconciler.js";

const receipt = (txHash = "fixture-tx"): SettlementReceipt => ({
  txHash,
  payer: "0xFixturePayer",
  payTo: "0xFixtureRecipient",
  amount: 7n,
  network: "eip155:2368",
  timestamp: 1000,
  success: true,
});

// 模拟JavaScript/JSON调用方传错状态类型；不是扩展公开boolean契约。
const withStatus = (status: unknown, txHash?: string): SettlementReceipt => ({
  ...receipt(txHash),
  success: status as boolean,
});

test("truthy nonboolean statuses never enter successful settlement totals", () => {
  const cases: [string, unknown][] = [
    ["text false", "false"],
    ["text true", "true"],
    ["number", 1],
    ["object", {}],
    ["array", []],
    ["boxed false", new Boolean(false)],
    ["fulfilled false Promise", Promise.resolve(false)],
    ["fulfilled true Promise", Promise.resolve(true)],
  ];
  // 先运行完整矩阵再断言，原版首个错误不会遮蔽其他状态类型。
  const results = cases.map(([name, status]) => {
    const reconciler = new SettlementReconciler();
    let rejected = false;
    try {
      reconciler.record(withStatus(status));
    } catch (error) {
      rejected = error instanceof Error && /success/.test(error.message);
    }
    return {
      name,
      rejected,
      stored: reconciler.getByTxHash("fixture-tx") !== undefined,
      ...reconciler.getSummary(),
    };
  });
  expect(results).toEqual(
    cases.map(([name]) => ({
      name,
      rejected: true,
      stored: false,
      totalSettledAmount: 0n,
      successfulSettlements: 0,
      failedSettlements: 0,
      uniquePayersCount: 0,
    })),
  );
});

test("falsey nonboolean statuses cannot disagree with failed-settlement queries", () => {
  const cases = [undefined, null, 0, NaN, ""];
  const results = cases.map((status) => {
    const reconciler = new SettlementReconciler();
    let rejected = false;
    try {
      reconciler.record(withStatus(status));
    } catch (error) {
      rejected = error instanceof Error && /success/.test(error.message);
    }
    return {
      rejected,
      failedTotal: reconciler.getSummary().failedSettlements,
      queriedFailures: reconciler.query({ success: false }).length,
      receipts: reconciler.query().length,
    };
  });
  expect(results).toEqual(
    cases.map(() => ({
      rejected: true,
      failedTotal: 0,
      queriedFailures: 0,
      receipts: 0,
    })),
  );
});

test("invalid status cannot bind the network or evict a valid receipt", () => {
  const reconciler = new SettlementReconciler(1);
  expect(() => reconciler.record(withStatus("false"))).toThrow(/success/);
  const accepted = { ...receipt("valid-tx"), network: "eip155:2366" };
  reconciler.record(accepted);
  expect(() =>
    reconciler.record({
      ...withStatus(null, "invalid-tx"),
      network: accepted.network,
    }),
  ).toThrow(/success/);
  expect(reconciler.query().map((item) => item.txHash)).toEqual(["valid-tx"]);
  expect(reconciler.getByPayer(accepted.payer)).toHaveLength(1);
  expect(reconciler.getByTxHash("invalid-tx")).toBeUndefined();
});

test("invalid duplicate status is rejected without altering the accepted receipt", () => {
  const reconciler = new SettlementReconciler();
  reconciler.record(receipt());
  expect(() => reconciler.record(withStatus("false"))).toThrow(/success/);
  expect(reconciler.getByTxHash("fixture-tx")?.success).toBe(true);
  expect(reconciler.getSummary().totalSettledAmount).toBe(7n);
  expect(reconciler.query()).toHaveLength(1);
});

test("literal statuses preserve summary query and permissive failed-amount behavior", () => {
  const reconciler = new SettlementReconciler();
  reconciler.record({ ...receipt("success-tx"), amount: "7" });
  reconciler.record({
    ...receipt("failure-tx"),
    success: false,
    amount: "not-atomic-units",
    errorReason: "fixture settlement failed",
  });
  expect(reconciler.getSummary()).toEqual({
    totalSettledAmount: 7n,
    successfulSettlements: 1,
    failedSettlements: 1,
    uniquePayersCount: 1,
  });
  expect(
    reconciler.query({ success: true }).map((item) => item.txHash),
  ).toEqual(["success-tx"]);
  expect(
    reconciler.query({ success: false }).map((item) => item.txHash),
  ).toEqual(["failure-tx"]);
  expect(reconciler.getByTxHash("success-tx")?.amount).toBe("7");
  expect(reconciler.getByTxHash("failure-tx")?.amountAtomic).toBe(0n);
});

test("status is read once and later caller mutations cannot change its classification", () => {
  const reconciler = new SettlementReconciler();
  let reads = 0;
  const input = receipt();
  Object.defineProperty(input, "success", {
    configurable: true,
    get: () => {
      reads++;
      return reads === 1 ? false : true;
    },
  });
  reconciler.record(input);
  expect(reads).toBe(1);
  Object.defineProperty(input, "success", { value: true });
  expect(reconciler.getByTxHash(input.txHash)?.success).toBe(false);
  expect(reconciler.getSummary().successfulSettlements).toBe(0);
  expect(reconciler.query({ success: false })).toHaveLength(1);
});
