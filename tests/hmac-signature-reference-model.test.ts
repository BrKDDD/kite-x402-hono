import { test } from "bun:test";
import { createHmac, timingSafeEqual } from "node:crypto";
import { verifyHmacSignature } from "../src/index.js";

// Independent reference model for the PUBLIC verifyHmacSignature contract.
// This file does not claim a production defect. It builds decisions from a
// separate path: independently constructed HMAC messages, an independent hex
// parser/comparator and an explicit tolerance state table, then compares those
// decisions with the exported helper. It never calls the helper to derive the
// expected answer.

const MOCK_NOW = 1_700_000_000_000;

/** Compute a signature without reusing the helper's message assembly. */
function referenceSignature(secret: string, parts: string[]): string {
  const hmac = createHmac("sha256", Buffer.from(secret, "utf8"));
  for (const part of parts) hmac.update(Buffer.from(part, "utf8"));
  return hmac.digest("hex");
}

/** Independent hex decoder: strict 64-nibble input, no Buffer leniency. */
function decodeSignature(hex: string): Uint8Array | null {
  if (!/^[a-fA-F0-9]{64}$/.test(hex)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    const hi = hex.charCodeAt(i * 2);
    const lo = hex.charCodeAt(i * 2 + 1);
    const nibble = (c: number) =>
      c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c - 55;
    out[i] = (nibble(hi) << 4) | nibble(lo);
  }
  return out;
}

interface Args {
  payload: string;
  secret: string;
  signature: string;
  // Explicit `| undefined` is required by exactOptionalPropertyTypes: the
  // models deliberately pass an absent option as a defined undefined value.
  timestamp?: string | undefined;
  tolerance?: number | undefined;
}

interface Decision {
  accepted: boolean;
  reason: "parameters" | "timestamp" | "signature";
}

/**
 * Reference decision from an explicit rule table:
 *  1. secret uses UTF-8 BYTE length (not JS string length)
 *  2. signature must be exactly 64 hex nibbles
 *  3. tolerance must be a non-negative safe integer
 *  4. timestamp, when present, must be all digits, safe-integer numeric, and
 *     within [-tolerance, +tolerance] of the mocked clock
 *  5. raw mode signs payload; timestamp mode signs `${timestamp}.${payload}`
 */
function referenceDecision(a: Args): Decision {
  const secretBytes = Buffer.byteLength(a.secret, "utf8");
  const signatureBytes = decodeSignature(a.signature);
  const tolerance = a.tolerance ?? 300_000;
  if (
    secretBytes < 32 ||
    signatureBytes === null ||
    !Number.isSafeInteger(tolerance) ||
    tolerance < 0
  )
    return { accepted: false, reason: "parameters" };

  let messageParts: string[];
  if (a.timestamp === undefined) {
    messageParts = [a.payload];
  } else {
    const numeric = Number(a.timestamp);
    const within =
      /^\d+$/.test(a.timestamp) &&
      Number.isSafeInteger(numeric) &&
      Math.abs(MOCK_NOW - numeric) <= tolerance;
    if (!within) return { accepted: false, reason: "timestamp" };
    // Sign the ORIGINAL header text, not its numeric form, so leading zeros
    // remain part of the signed message.
    messageParts = [a.timestamp, ".", a.payload];
  }

  const expected = referenceSignature(a.secret, messageParts);
  const expectedBytes = decodeSignature(expected)!;
  const accepted = timingSafeEqual(
    Buffer.from(expectedBytes),
    Buffer.from(signatureBytes),
  );
  return { accepted, reason: "signature" };
}

function observedError(error: string | undefined): Decision["reason"] {
  if (error === "Invalid signature parameters") return "parameters";
  if (error === "Invalid or expired timestamp") return "timestamp";
  return "signature";
}

async function run(a: Args) {
  const result = await verifyHmacSignature(
    a.payload,
    a.secret,
    a.signature,
    a.timestamp,
    a.tolerance,
  );
  return { accepted: result.isValid, reason: observedError(result.error) };
}

async function compare(a: Args, label: string) {
  const expected = referenceDecision(a);
  const actual = await run(a);
  if (
    actual.accepted !== expected.accepted ||
    actual.reason !== expected.reason
  ) {
    throw new Error(
      `${label}: reference=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`,
    );
  }
}

function withClock(fn: () => Promise<void>) {
  const original = Date.now;
  Date.now = () => MOCK_NOW;
  return fn().finally(() => {
    Date.now = original;
  });
}

const SECRET = "s".repeat(32);
const OTHER_SECRET = "o".repeat(32);
const PAYLOADS = [
  "",
  "hello",
  "a.b.c",
  "line1\nline2",
  "unicode-\u{1F600}-\u00e9",
  "x".repeat(4096),
];
const TIMESTAMPS = [
  undefined,
  String(MOCK_NOW),
  String(MOCK_NOW - 1),
  String(MOCK_NOW + 1),
  String(MOCK_NOW - 300_000),
  String(MOCK_NOW + 300_000),
  String(MOCK_NOW - 300_001),
  String(MOCK_NOW + 300_001),
  String(MOCK_NOW - 299_999),
  "0" + MOCK_NOW, // leading zero: valid digits, numeric within window
  "",
  "12.5",
  "-1",
  String(Number.MAX_SAFE_INTEGER),
  "1e12",
  " 123 ",
];

function signedArgs(
  payload: string,
  timestamp: string | undefined,
  secret = SECRET,
): Args {
  const parts = timestamp === undefined ? [payload] : [timestamp, ".", payload];
  return {
    payload,
    secret,
    signature: referenceSignature(secret, parts),
    timestamp,
  };
}

test("raw-mode signatures: independent HMAC over all payload shapes", async () => {
  await withClock(async () => {
    for (const payload of PAYLOADS) {
      await compare(
        signedArgs(payload, undefined),
        `raw accept ${payload.slice(0, 12)}`,
      );

      const good = referenceSignature(SECRET, [payload]);
      // Flip one nibble in every byte position class of the digest.
      for (const index of [0, 1, 31, 32, 63]) {
        const flipped =
          good.slice(0, index) +
          (good[index] === "0" ? "1" : "0") +
          good.slice(index + 1);
        await compare(
          { payload, secret: SECRET, signature: flipped },
          `raw flip@${index} ${payload.slice(0, 12)}`,
        );
      }

      await compare(
        {
          payload,
          secret: SECRET,
          signature: referenceSignature(OTHER_SECRET, [payload]),
        },
        `raw wrong-secret ${payload.slice(0, 12)}`,
      );
      await compare(
        { payload, secret: SECRET, signature: good.toUpperCase() },
        `raw uppercase ${payload.slice(0, 12)}`,
      );
    }
  });
});

test("timestamp mode: tolerance window and header text are signed verbatim", async () => {
  await withClock(async () => {
    for (const payload of PAYLOADS) {
      for (const timestamp of TIMESTAMPS) {
        if (timestamp === undefined) continue;
        const args = signedArgs(payload, timestamp);
        await compare(args, `ts ${timestamp} ${payload.slice(0, 12)}`);

        // Also verify that a signature made from the NUMERIC form is rejected
        // whenever the header had a non-canonical representation.
        if (timestamp !== String(Number(timestamp))) {
          const numericSig = referenceSignature(SECRET, [
            String(Number(timestamp)),
            ".",
            payload,
          ]);
          await compare(
            { ...args, signature: numericSig },
            `ts numeric-form ${timestamp} ${payload.slice(0, 12)}`,
          );
        }
      }
    }
  });
});

test("parameter admission: secret bytes, hex shape and tolerance form", async () => {
  await withClock(async () => {
    const payload = "admission";
    const goodSig = referenceSignature(SECRET, [payload]);
    const secrets = [
      "",
      "s".repeat(31),
      SECRET,
      "s".repeat(33),
      "\u{1F600}".repeat(8), // 32 code points, 128 UTF-8 bytes
      "\u00e9".repeat(16), // 16 code points, 32 UTF-8 bytes
      "\u00e9".repeat(15), // 15 code points, 30 UTF-8 bytes
    ];
    const signatures = [
      "",
      goodSig.slice(0, 63),
      goodSig + "0",
      goodSig.replace(/^[0-9a-f]/, "g"),
      goodSig.replace(/^[0-9a-f]/, "G"),
      goodSig.toUpperCase(),
      "0x" + goodSig.slice(2),
    ];
    const tolerances = [
      undefined,
      0,
      1,
      300_000,
      -1,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      1.5,
    ];

    for (const secret of secrets) {
      for (const signature of [goodSig, ...signatures]) {
        await compare(
          { payload, secret, signature },
          `secret=${Buffer.byteLength(secret)} sig=${signature.slice(0, 8)}`,
        );
      }
    }
    for (const tolerance of tolerances) {
      for (const timestamp of [String(MOCK_NOW), String(MOCK_NOW - 1)]) {
        const sig = referenceSignature(SECRET, [timestamp, ".", payload]);
        await compare(
          { payload, secret: SECRET, signature: sig, timestamp, tolerance },
          `tolerance=${String(tolerance)} ts=${timestamp}`,
        );
      }
    }
  });
});

test("cross product: secret x timestamp x tolerance decisions never drift", async () => {
  await withClock(async () => {
    const payload = "cross-product";
    const secrets = ["s".repeat(31), SECRET, "\u00e9".repeat(16)];
    const timestamps = [
      undefined,
      String(MOCK_NOW),
      String(MOCK_NOW + 300_001),
      "0" + MOCK_NOW,
      "bad",
    ];
    const tolerances = [0, 1, 300_000, -1];
    let checks = 0;
    for (const secret of secrets) {
      for (const timestamp of timestamps) {
        for (const tolerance of tolerances) {
          const canonical = signedArgs(payload, timestamp, secret);
          await compare(
            { ...canonical, tolerance },
            `cross canonical ${Buffer.byteLength(secret)} ${String(timestamp)} ${tolerance}`,
          );
          // A signature computed in raw mode must stay invalid whenever a
          // timestamp header is supplied, even within an accepted window.
          const rawSignature = referenceSignature(secret, [payload]);
          await compare(
            {
              payload,
              secret,
              signature: rawSignature,
              timestamp,
              tolerance,
            },
            `cross raw-sig under ts ${Buffer.byteLength(secret)} ${String(timestamp)} ${tolerance}`,
          );
          checks += 2;
        }
      }
    }
    // Guard the model itself: 3 secrets x 5 timestamps x 4 tolerances x 2.
    if (checks !== 120) throw new Error(`cross product collapsed to ${checks}`);
  });
});
