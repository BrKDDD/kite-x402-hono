import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { verifyHmacSignature } from "../src/index.js";

const secret = "k".repeat(32);

test("ill-formed UTF-16 payloads cannot share an authenticated HMAC", async () => {
  // Node encodes both lone surrogates as U+FFFD, so this signature matches
  // either distinct JavaScript string unless the verifier rejects them.
  const signature = createHmac("sha256", secret)
    .update("payload\uD800")
    .digest("hex");
  expect(await verifyHmacSignature("payload\uD800", secret, signature)).toEqual(
    {
      isValid: false,
      error: "Invalid signature parameters",
    },
  );
  expect(await verifyHmacSignature("payload\uD801", secret, signature)).toEqual(
    {
      isValid: false,
      error: "Invalid signature parameters",
    },
  );
});

test("ill-formed UTF-16 secrets are rejected instead of colliding", async () => {
  const first = "k".repeat(31) + "\uD800";
  const second = "k".repeat(31) + "\uD801";
  const signature = createHmac("sha256", first).update("{}").digest("hex");
  for (const candidate of [first, second]) {
    expect(await verifyHmacSignature("{}", candidate, signature)).toEqual({
      isValid: false,
      error: "Invalid signature parameters",
    });
  }
});

test("non-string parameters return a fixed result instead of throwing", async () => {
  const signature = createHmac("sha256", secret).update("{}").digest("hex");
  const cases: [unknown, unknown, unknown][] = [
    [null, secret, signature],
    [{}, secret, signature],
    ["{}", null, signature],
    ["{}", 32, signature],
    ["{}", secret, { toString: () => signature }],
  ];
  for (const [payload, candidateSecret, candidateSignature] of cases) {
    expect(
      await verifyHmacSignature(
        payload as string,
        candidateSecret as string,
        candidateSignature as string,
      ),
    ).toEqual({
      isValid: false,
      error: "Invalid signature parameters",
    });
  }
});

test("non-string timestamp headers are not coerced into freshness evidence", async () => {
  const timestamp = String(Date.now());
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.{}`)
    .digest("hex");
  for (const header of [
    Number(timestamp),
    { toString: () => timestamp },
    Symbol("time"),
    {
      valueOf() {
        throw new Error("unexpected conversion");
      },
    },
  ]) {
    expect(
      await verifyHmacSignature(
        "{}",
        secret,
        signature,
        header as unknown as string,
      ),
    ).toEqual({
      isValid: false,
      error: "Invalid or expired timestamp",
    });
  }
});

test("well-formed Unicode payloads and secrets remain accepted", async () => {
  const unicodeSecret = "s".repeat(30) + "🔐";
  const payload = '{"note":"本地验收😀"}';
  const signature = createHmac("sha256", unicodeSecret)
    .update(payload)
    .digest("hex");
  expect(await verifyHmacSignature(payload, unicodeSecret, signature)).toEqual({
    isValid: true,
  });
});
