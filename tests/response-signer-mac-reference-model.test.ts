import { test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import {
  ResponseSigner,
  type ResponseReceipt,
} from "../src/response-signer.js";

// Independent reference model for the PUBLIC ResponseSigner MAC contract.
// This file does not claim a production defect and changes no production code.
// It reconstructs the documented v1 MAC frame from scratch (version tag, keyId
// and six bound fields), computes HMAC on a separate path, and compares
// signReceipt / verifyReceipt decisions against that model. It never calls a
// production method to derive an expected MAC.

const SECRET = "reference-secret-32-bytes-minimum-abcdef";
const OTHER_SECRET = "another-secret-32-bytes-minimum-xyz123";
const DEFAULT_KEY_ID = "kite-receipt-k1";
const FIXED_NOW = 1_760_000_000_000; // fixed inside a fresh timestamp window

interface Case {
  secret: string;
  keyId?: string | undefined;
  tx: string;
  req: string;
  status: number;
  body: string;
  timestamp: number;
}

/** Independent body hash. */
function referenceBodyHash(body: string): string {
  return (
    "0x" + createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex")
  );
}

/** Independent MAC: reconstruct the documented v1 frame by hand. */
function referenceMac(c: Case): string {
  const frame = JSON.stringify([
    "kite-receipt-v1",
    c.keyId ?? DEFAULT_KEY_ID,
    c.tx,
    c.req,
    c.status,
    referenceBodyHash(c.body),
    c.timestamp,
  ]);
  const hmac = createHmac("sha256", Buffer.from(c.secret, "utf8"));
  hmac.update(Buffer.from(frame, "utf8"));
  return "hmac_" + hmac.digest("hex");
}

/** Independent freshness predicate. */
function referenceFresh(age: number, maxAge: number): boolean {
  return age >= 0 && age <= maxAge && Number.isSafeInteger(age);
}

function withClock(fn: () => void) {
  const original = Date.now;
  Date.now = () => FIXED_NOW;
  try {
    fn();
  } finally {
    Date.now = original;
  }
}

function buildSigner(c: Case): ResponseSigner {
  // Omit keyId entirely when undefined: ResponseSignerOptions.keyId is not
  // allowed to be an explicit undefined under exactOptionalPropertyTypes.
  return c.keyId === undefined
    ? new ResponseSigner({ signingSecret: c.secret })
    : new ResponseSigner({ signingSecret: c.secret, keyId: c.keyId });
}

function compareMac(c: Case, label: string) {
  const signer = buildSigner(c);
  withClock(() => {
    const { receipt } = signer.signReceipt(c.tx, c.req, c.status, c.body);
    if (receipt.timestampMs !== c.timestamp)
      throw new Error(`${label}: mocked clock not applied`);
    const expected = referenceMac(c);
    if (receipt.signature !== expected)
      throw new Error(`${label}: signature drift from reference MAC`);
    if (receipt.bodyHash !== referenceBodyHash(c.body))
      throw new Error(`${label}: body hash drift`);
  });
}

function compareVerify(
  c: Case,
  mutate: (receipt: ResponseReceipt) => void,
  bodyForVerify: string,
  expected: boolean,
  label: string,
) {
  const signer = buildSigner(c);
  withClock(() => {
    const { receipt } = signer.signReceipt(c.tx, c.req, c.status, c.body);
    mutate(receipt);
    const actual = signer.verifyReceipt(receipt, bodyForVerify);
    if (actual !== expected)
      throw new Error(`${label}: reference=${expected} actual=${actual}`);
  });
}

const CASES: Case[] = [
  {
    secret: SECRET,
    tx: "0xtx123",
    req: "req-456",
    status: 200,
    body: '{"ok":true}',
    timestamp: FIXED_NOW,
  },
  {
    secret: SECRET,
    tx: "0xABCDEF",
    req: "req_1.2:3~4",
    status: 404,
    body: "",
    timestamp: FIXED_NOW,
  },
  {
    secret: SECRET,
    keyId: "custom-key-01",
    tx: "0xtx",
    req: "r1",
    status: 599,
    body: "unicode-\u{1F600}",
    timestamp: FIXED_NOW,
  },
  {
    secret: "s".repeat(64),
    tx: "tx-no-prefix",
    req: "req-xyz",
    status: 100,
    body: "x".repeat(2048),
    timestamp: FIXED_NOW,
  },
];

test("independent MAC reproduction reproduces field order, version prefix and keyId binding", () => {
  for (const c of CASES) {
    compareMac(c, `mac ${c.tx} / ${c.req}`);
    // The keyId is inside the signed frame: same fields under a different
    // keyId must produce a different reference MAC.
    const alt: Case = { ...c, keyId: c.keyId ? DEFAULT_KEY_ID : "alt-key-77" };
    if (referenceMac(alt) === referenceMac(c))
      throw new Error(`keyId not bound in reference frame for ${c.tx}`);
    // Secret is outside the frame but inside the HMAC: changing it must move
    // the MAC even though the frame text is identical.
    if (referenceMac({ ...c, secret: OTHER_SECRET }) === referenceMac(c))
      throw new Error(`secret not bound in reference MAC for ${c.tx}`);
  }
});

test("receipt verification matches an independent per-field tamper matrix", () => {
  for (const c of CASES) {
    compareVerify(c, () => {}, c.body, true, `honest ${c.tx}`);
    compareVerify(c, () => {}, c.body + "!", false, `body tamper ${c.tx}`);
    compareVerify(
      c,
      (r) => {
        r.paymentTxHash =
          r.paymentTxHash === "0xalt-tx" ? "0xanother-tx" : "0xalt-tx";
      },
      c.body,
      false,
      `tx tamper ${c.tx}`,
    );
    compareVerify(
      c,
      (r) => {
        r.requestId = r.requestId === "alt-req" ? "another-req" : "alt-req";
      },
      c.body,
      false,
      `requestId tamper ${c.tx}`,
    );
    compareVerify(
      c,
      (r) => {
        r.statusCode = r.statusCode === 200 ? 201 : 200;
      },
      c.body,
      false,
      `status tamper ${c.tx}`,
    );
    compareVerify(
      c,
      (r) => {
        r.timestampMs += 1;
      },
      c.body,
      false,
      `timestamp tamper ${c.tx}`,
    );
    compareVerify(
      c,
      (r) => {
        r.signature = "hmac_" + "0".repeat(64);
      },
      c.body,
      false,
      `signature tamper ${c.tx}`,
    );
  }
});

test("age window and status boundaries agree with an independent time model", () => {
  const base = CASES[0]!;
  const ages = [0, 1, 299_999, 300_000, 300_001, -1];
  for (const age of ages) {
    const signer = buildSigner(base);
    const timestamp = FIXED_NOW - age;
    // Build the receipt wholly from the reference model at this timestamp,
    // so the MAC stays internally consistent while only the AGE varies.
    const receipt: ResponseReceipt = {
      paymentTxHash: base.tx,
      requestId: base.req,
      timestampMs: timestamp,
      statusCode: base.status,
      bodyHash: referenceBodyHash(base.body),
      signature: referenceMac({ ...base, timestamp }),
    };
    withClock(() => {
      const expected = referenceFresh(age, 300_000);
      const actual = signer.verifyReceipt(receipt, base.body);
      if (actual !== expected)
        throw new Error(`age ${age}: reference=${expected} actual=${actual}`);
    });
  }
  // Boundary statuses that the signer accepts must still match the model MAC.
  for (const status of [100, 200, 404, 599]) {
    compareMac({ ...base, status }, `status boundary ${status}`);
  }
});

test("cross product of secret form, keyId and field tamper never authenticates a forged receipt", () => {
  const secrets = [SECRET, OTHER_SECRET, "s".repeat(64)];
  const keyIds: Array<string | undefined> = [
    undefined,
    DEFAULT_KEY_ID,
    "custom-key-01",
  ];
  const bodies = ["", "a", "unicode-\u{1F600}", "x".repeat(512)];
  let checks = 0;
  for (const secret of secrets) {
    for (const keyId of keyIds) {
      for (const body of bodies) {
        const c: Case = {
          secret,
          keyId,
          tx: "0xcross",
          req: "req-cross",
          status: 200,
          body,
          timestamp: FIXED_NOW,
        };
        compareMac(
          c,
          `cross mac ${secret.length}/${String(keyId)}/${body.length}`,
        );
        compareVerify(c, () => {}, body, true, `cross honest ${body.length}`);
        compareVerify(
          c,
          (r) => {
            r.bodyHash = referenceBodyHash(body + "tampered");
          },
          body,
          false,
          `cross forged bhash ${body.length}`,
        );
        checks += 3;
      }
    }
  }
  if (checks !== 108) throw new Error(`cross product collapsed to ${checks}`);
});
