import { expect, test } from "bun:test";
import { ResponseSigner } from "../src/response-signer.js";

const signer = new ResponseSigner({
  signingSecret: "synthetic-response-signer-body-test-secret-32",
});
const body = '{"result":"protected"}';

function validReceipt() {
  return signer.signReceipt("tx-body", "req-body", 200, body).receipt;
}

test.each([
  ["undefined", undefined],
  ["null", null],
  ["number", 123],
  ["boolean", true],
  ["bigint", 123n],
  ["symbol", Symbol("body")],
  ["plain object", { body }],
  ["array", [body]],
  ["boxed string", new String(body)],
  ["function", () => body],
])(
  "verifyReceipt returns false instead of throwing for %s response body",
  (_label, value) => {
    const receipt = validReceipt();
    expect(() =>
      signer.verifyReceipt(receipt, value as unknown as string),
    ).not.toThrow();
    expect(signer.verifyReceipt(receipt, value as unknown as string)).toBe(
      false,
    );
  },
);

test("valid string response bodies retain existing authenticate and tamper results", () => {
  const receipt = validReceipt();
  expect(signer.verifyReceipt(receipt, body)).toBe(true);
  expect(signer.verifyReceipt(receipt, '{"result":"changed"}')).toBe(false);
});

test("receipt fields are still snapshotted once when the body type is invalid", () => {
  const receipt = validReceipt();
  let reads = 0;
  const input = {
    ...receipt,
    get signature() {
      reads++;
      return receipt.signature;
    },
  };
  expect(signer.verifyReceipt(input, undefined as unknown as string)).toBe(
    false,
  );
  expect(reads).toBe(1);
});
