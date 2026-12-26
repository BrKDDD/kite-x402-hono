import { expect, test } from "bun:test";
import { SettlementReconciler } from "../src/settlement-reconciler.js";

test("the empty-payer option filters receipts recorded without a payer", () => {
  const reconciler = new SettlementReconciler();
  const receipt = {
    txHash: "unattributed",
    payer: "",
    payTo: "0x1234567890123456789012345678901234567890",
    amount: "1",
    network: "eip155:2368",
    timestamp: 10,
    success: true,
  };
  reconciler.record({
    ...receipt,
    txHash: "attributed",
    payer: "0x2222222222222222222222222222222222222222",
  });
  reconciler.record(receipt);

  expect(reconciler.query()).toHaveLength(2);
  const filter = { payer: "", matchEmptyPayer: true };
  expect(reconciler.query({ ...filter, success: true, limit: 1 })).toEqual(
    reconciler.getByPayer(""),
  );
  expect(reconciler.query({ ...filter, success: false })).toEqual([]);
});
