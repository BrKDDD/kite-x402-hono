import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  ResponseSigner,
  type ResponseReceipt,
} from "../src/response-signer.js";

const secret = "local-fixture-secret-for-identifier-tests-32bytes";

test("signReceipt and constructor enforce string identifiers and secret types", () => {
  expect(
    () =>
      new ResponseSigner({
        signingSecret: secret,
        keyId: "bad key\r\n",
      }),
  ).toThrow("Invalid receipt identifier");

  expect(
    () =>
      new ResponseSigner({
        signingSecret: null as unknown as string,
      }),
  ).toThrow("at least 32 bytes");

  const signer = new ResponseSigner({ signingSecret: secret });
  for (const invalid of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    null,
    undefined,
  ]) {
    expect(() =>
      signer.signReceipt(invalid as unknown as string, "req-1", 200, "body"),
    ).toThrow("Invalid receipt identifier");
    expect(() =>
      signer.signReceipt("tx-1", invalid as unknown as string, 200, "body"),
    ).toThrow("Invalid receipt identifier");
  }
});

test("verifyReceipt safely rejects JSON-null aliased identifiers and malformed types without throwing", () => {
  const signer = new ResponseSigner({ signingSecret: secret });
  const now = Date.now();
  const bodyHash = signer.hashContent("body");
  const nullAliasedMac =
    "hmac_" +
    createHmac("sha256", secret)
      .update(
        JSON.stringify([
          "kite-receipt-v1",
          "kite-receipt-k1",
          null,
          "req-1",
          200,
          bodyHash,
          now,
        ]),
      )
      .digest("hex");

  for (const badTx of [Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
    const forged = {
      paymentTxHash: badTx,
      requestId: "req-1",
      timestampMs: now,
      statusCode: 200,
      bodyHash,
      signature: nullAliasedMac,
    } as unknown as ResponseReceipt;
    expect(signer.verifyReceipt(forged, "body")).toBe(false);
  }

  const valid = signer.signReceipt("tx-1", "req-1", 200, "body").receipt;
  expect(signer.verifyReceipt(null as unknown as ResponseReceipt, "body")).toBe(
    false,
  );
  expect(
    signer.verifyReceipt(
      {
        ...valid,
        signature: { toString: () => valid.signature } as unknown as string,
      },
      "body",
    ),
  ).toBe(false);
  expect(
    signer.verifyReceipt(
      { ...valid, paymentTxHash: 1n as unknown as string },
      "body",
    ),
  ).toBe(false);
  expect(signer.verifyReceipt({ ...valid, timestampMs: -1 }, "body")).toBe(
    false,
  );
});
