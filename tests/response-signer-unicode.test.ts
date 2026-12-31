import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { ResponseSigner } from "../src/response-signer.js";

const signer = new ResponseSigner({
  signingSecret: "synthetic-response-signer-unicode-secret-32",
});

const malformed = [
  ["lone high surrogate", "\ud800"],
  ["lone low surrogate", "\udc00"],
  ["high surrogate followed by text", "a\ud83db"],
  ["trailing high surrogate", "body\udbff"],
  ["reversed surrogate pair", "\ude00\ud83d"],
] as const;

test.each(malformed)("signReceipt and hashContent reject %s", (_name, body) => {
  expect(() => signer.hashContent(body)).toThrow(
    "Response content must be well-formed Unicode",
  );
  expect(() => signer.signReceipt("tx", "req", 200, body)).toThrow(
    "Response content must be well-formed Unicode",
  );
});

test.each(malformed)(
  "verifyReceipt does not authenticate %s as replacement text",
  (_name, body) => {
    const replacement = Buffer.from(body, "utf8").toString("utf8");
    const { receipt } = signer.signReceipt("tx", "req", 200, replacement);
    expect(signer.verifyReceipt(receipt, replacement)).toBe(true);
    expect(signer.verifyReceipt(receipt, body)).toBe(false);
  },
);

test.each([
  "",
  "plain response",
  "\ufffd",
  "\u0000",
  "中文",
  "\ud800\udc00",
  "\udbff\udfff",
  '{"message":"\\ud800"}',
  "😀 and 🪁",
])(
  "well-formed response %j retains its existing hash and signature",
  (body) => {
    const expected =
      "0x" +
      createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex");
    const { receipt } = signer.signReceipt("tx", "req", 200, body);
    expect(receipt.bodyHash).toBe(expected);
    expect(signer.hashContent(body)).toBe(expected);
    expect(signer.verifyReceipt(receipt, body)).toBe(true);
    expect(signer.verifyReceipt(receipt, body + "!")).toBe(false);
  },
);
