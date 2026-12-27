import { describe, expect, test } from "bun:test";

import {
  checkPaymentChallenge,
  formatPaymentChallenge,
  type PaymentChallengeOptions,
  type PaymentChallengeReport,
} from "../src/index.js";

/**
 * Independent oracle for the unpaid payment-challenge diagnostic contract.
 *
 * Every expectation below is derived from a standalone model: network and asset
 * descriptors, URL / amount / address / body admission rules, canonical base64
 * codec, UTF-8 fatal decoding, the accepts classification lattice and the text
 * formatter are all reimplemented here without calling the production helpers
 * or deriving expectations from production verdicts.
 *
 * No production defect is claimed: this is coverage-driven contract pinning.
 */

type Code = PaymentChallengeReport["code"];

interface Chain {
  readonly network: string;
  readonly asset: string;
}

const CHAINS = {
  mainnet: {
    network: "eip155:2366",
    asset: "0x7aB6f3ed87C42eF0aDb67Ed95090f8bF5240149e",
  },
  testnet: {
    network: "eip155:2368",
    asset: "0x38129cf4CE5E183eFF248F42A7D345Bb1B47621A",
  },
} as const satisfies Record<string, Chain>;

const PAY_TO = "0x1234567890123456789012345678901234567890";
const OTHER_ADDRESS = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
const ZERO_ADDRESS = "0x" + "0".repeat(40);

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const AMOUNT_RE = /^[1-9]\d{0,77}$/;
const HEX_ADDRESS_RE = /^0x[\da-fA-F]{40}$/;
const MAX_UINT256 = 1n << 256n;

function referenceAmount(value: unknown): value is string {
  return (
    typeof value === "string" &&
    AMOUNT_RE.test(value) &&
    BigInt(value) < MAX_UINT256
  );
}

function referenceAddress(value: unknown): value is string {
  return (
    typeof value === "string" &&
    HEX_ADDRESS_RE.test(value) &&
    !/^0x0{40}$/i.test(value)
  );
}

function referenceChain(identifier: string | number): Chain | undefined {
  const norm = String(identifier).trim().toLowerCase();
  if (norm === "mainnet" || norm === "2366" || norm === "eip155:2366")
    return CHAINS.mainnet;
  if (norm === "testnet" || norm === "2368" || norm === "eip155:2368")
    return CHAINS.testnet;
  return undefined;
}

function referenceValidate(
  options: PaymentChallengeOptions,
): string | { chain: Chain; expectedPayTo: string; method: "GET" | "POST" } {
  let url: URL;
  try {
    url = new URL(options.url);
  } catch {
    return "Supply a valid HTTP(S) payment endpoint URL.";
  }
  if (
    url.username ||
    url.password ||
    url.href.includes("#") ||
    !["https:", "http:"].includes(url.protocol) ||
    (url.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  )
    return "Use HTTPS without credentials or fragment; localhost HTTP is allowed.";
  const chain = referenceChain(options.expectedNetwork);
  if (!chain) return "Select an expected Kite mainnet or testnet network.";
  const expectedAmount = options.expectedAmount;
  if (!referenceAmount(expectedAmount))
    return "Expected amount must be a canonical positive uint256 atomic amount.";
  const payTo = options.expectedPayTo;
  if (!referenceAddress(payTo))
    return "Expected recipient must be a nonzero EVM address.";
  const timeoutMs = options.timeoutMs ?? 5000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000)
    return "Challenge timeout must be 1–300000 milliseconds.";
  const method = options.method ?? "GET";
  if (method !== "GET" && method !== "POST")
    return "Challenge method must be GET or POST.";
  if (options.jsonBody !== undefined) {
    if (method !== "POST") return "JSON body requires explicit POST.";
    if (
      typeof options.jsonBody !== "string" ||
      options.jsonBody.length > 16384 ||
      Buffer.byteLength(options.jsonBody, "utf8") > 16384
    )
      return "JSON body must be text of at most 16384 UTF-8 bytes.";
    try {
      JSON.parse(options.jsonBody);
    } catch {
      return "JSON body must contain valid JSON.";
    }
  }
  return { chain, expectedPayTo: payTo.toLowerCase(), method };
}

/** Independent canonical base64 codec: rejects non-zero padding bits. */
function referenceBase64Decode(header: string): Uint8Array | undefined {
  if (
    header.length > 65536 ||
    header.length % 4 !== 0 ||
    !BASE64_RE.test(header)
  )
    return undefined;
  const bytes: number[] = [];
  for (let i = 0; i < header.length; i += 4) {
    const a = BASE64_ALPHABET.indexOf(header[i]!);
    const b = BASE64_ALPHABET.indexOf(header[i + 1]!);
    const c =
      header[i + 2] === "=" ? -1 : BASE64_ALPHABET.indexOf(header[i + 2]!);
    const d =
      header[i + 3] === "=" ? -1 : BASE64_ALPHABET.indexOf(header[i + 3]!);
    if (a < 0 || b < 0 || (c < 0 && d >= 0)) return undefined;
    const first = (a << 2) | (b >> 4);
    bytes.push(first);
    if (c >= 0) {
      bytes.push(((b & 15) << 4) | (c >> 2));
      if (d >= 0) {
        bytes.push(((c & 3) << 6) | d);
      } else if ((c & 3) !== 0) {
        return undefined; // non-canonical padding bits
      }
    } else if ((b & 15) !== 0) {
      return undefined; // non-canonical padding bits
    }
  }
  return new Uint8Array(bytes);
}

function referenceBase64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out +=
      BASE64_ALPHABET[b0 >> 2]! +
      BASE64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)]! +
      (i + 1 < bytes.length
        ? BASE64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)]!
        : "=") +
      (i + 2 < bytes.length ? BASE64_ALPHABET[b2 & 63]! : "=");
  }
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

interface ReferenceVerdict {
  readonly code: Code;
  readonly alternatives: { index: number; code: Code }[];
  readonly matchedIndex?: number;
}

function referenceHeaderVerdict(
  header: string | null,
  chain: Chain,
  expectedAmount: string,
  expectedPayTo: string,
): ReferenceVerdict {
  if (!header) return { code: "missing_header", alternatives: [] };
  const decoded = referenceBase64Decode(header);
  if (!decoded || referenceBase64Encode(decoded) !== header)
    return { code: "invalid_challenge", alternatives: [] };
  let text: string;
  let body: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(decoded);
    body = JSON.parse(text);
  } catch {
    return { code: "invalid_challenge", alternatives: [] };
  }
  if (!isRecord(body) || body.x402Version !== 2)
    return {
      code: isRecord(body) ? "protocol_mismatch" : "invalid_challenge",
      alternatives: [],
    };
  if (
    !Array.isArray(body.accepts) ||
    body.accepts.length < 1 ||
    body.accepts.length > 100
  )
    return { code: "invalid_challenge", alternatives: [] };
  const alternatives: { index: number; code: Code }[] = [];
  for (const [index, entry] of body.accepts.entries()) {
    let code: Code;
    if (
      !isRecord(entry) ||
      !referenceAmount(entry.amount) ||
      !referenceAddress(entry.payTo) ||
      typeof entry.asset !== "string" ||
      !HEX_ADDRESS_RE.test(entry.asset) ||
      typeof entry.network !== "string" ||
      !Number.isSafeInteger(entry.maxTimeoutSeconds) ||
      (entry.maxTimeoutSeconds as number) <= 0
    )
      code = "invalid_challenge";
    else if (entry.scheme !== "exact") code = "protocol_mismatch";
    else if (entry.network !== chain.network) code = "network_mismatch";
    else if (entry.asset.toLowerCase() !== chain.asset.toLowerCase())
      code = "asset_mismatch";
    else if (entry.amount !== expectedAmount) code = "amount_mismatch";
    else if (entry.payTo.toLowerCase() !== expectedPayTo)
      code = "recipient_mismatch";
    else code = "ok";
    alternatives.push({ index, code });
  }
  const match = alternatives.find((a) => a.code === "ok");
  return match
    ? { code: "ok", alternatives, matchedIndex: match.index }
    : { code: alternatives[0]!.code, alternatives };
}

function referenceResponseVerdict(
  status: number,
  header: string | null,
  chain: Chain,
  expectedAmount: string,
  expectedPayTo: string,
): ReferenceVerdict {
  if (status >= 300 && status < 400)
    return { code: "redirect", alternatives: [] };
  if (status !== 402) return { code: "not_payment_required", alternatives: [] };
  return referenceHeaderVerdict(header, chain, expectedAmount, expectedPayTo);
}

function referenceFormat(report: PaymentChallengeReport): string {
  return [
    report.ok
      ? "Payment challenge checks passed."
      : "Payment challenge checks failed.",
    `Result: ${report.code}${report.status ? ` (HTTP ${report.status})` : ""}`,
    ...report.alternatives.map((a) => `Alternative ${a.index}: ${a.code}`),
    "No payment was signed or sent. This does not prove wallet ownership or successful settlement.",
  ].join("\n");
}

const baseOptions: PaymentChallengeOptions = {
  url: "https://gateway.example/v1/echo",
  expectedNetwork: "testnet",
  expectedAmount: "1000000000000000",
  expectedPayTo: PAY_TO,
};

function challengeHeader(body: unknown): string {
  return referenceBase64Encode(new TextEncoder().encode(JSON.stringify(body)));
}

/** Flip unused padding bits while keeping the decoded bytes identical. */
function nonCanonicalPaddingVariant(header: string): string {
  if (header.endsWith("==")) {
    const index = BASE64_ALPHABET.indexOf(header[header.length - 3]!);
    return header.slice(0, -3) + BASE64_ALPHABET[index! | 15]! + "==";
  }
  if (header.endsWith("=")) {
    const index = BASE64_ALPHABET.indexOf(header[header.length - 2]!);
    return header.slice(0, -2) + BASE64_ALPHABET[index! | 3]! + "=";
  }
  throw new Error("Expected padded base64");
}

function goodAccepts(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    scheme: "exact",
    network: CHAINS.testnet.network,
    asset: CHAINS.testnet.asset,
    amount: baseOptions.expectedAmount,
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    ...overrides,
  };
}

async function runWithResponse(
  status: number,
  header: string | null,
  options: PaymentChallengeOptions = baseOptions,
): Promise<PaymentChallengeReport> {
  return checkPaymentChallenge(options, async (_url, init) => {
    expect(init.signal?.aborted).toBe(false);
    return new Response(null, {
      status,
      headers: header === null ? {} : { "payment-required": header },
    });
  });
}

describe("checkPaymentChallenge independent reference model", () => {
  test("applies the same operator-input admission boundary as the model", async () => {
    const invalid: [string, Partial<PaymentChallengeOptions>][] = [
      ["bad url", { url: "not a url" }],
      ["userinfo", { url: "https://user:pw@gateway.example/v1" }],
      ["empty fragment", { url: "https://gateway.example/v1#" }],
      ["fragment", { url: "https://gateway.example/v1#x" }],
      ["ftp", { url: "ftp://gateway.example/v1" }],
      ["remote http", { url: "http://gateway.example/v1" }],
      ["http non-loopback", { url: "http://0.0.0.0/v1" }],
      ["unknown network", { expectedNetwork: "kite" }],
      ["zero amount", { expectedAmount: "0" }],
      ["leading zero amount", { expectedAmount: "01" }],
      ["decimal amount", { expectedAmount: "1.5" }],
      ["plus amount", { expectedAmount: "+1" }],
      ["empty amount", { expectedAmount: "" }],
      ["uint256 overflow", { expectedAmount: "9".repeat(78) }],
      ["uint256 2e77", { expectedAmount: "2" + "0".repeat(77) }],
      ["zero address", { expectedPayTo: ZERO_ADDRESS }],
      ["short address", { expectedPayTo: "0x1234" }],
      ["no prefix address", { expectedPayTo: PAY_TO.slice(2) }],
      ["timeout zero", { timeoutMs: 0 }],
      ["timeout too large", { timeoutMs: 300001 }],
      ["timeout float", { timeoutMs: 1.5 }],
      ["timeout unsafe", { timeoutMs: Number.MAX_SAFE_INTEGER + 1 }],
      ["bad method", { method: "PUT" as never }],
      ["body on GET", { jsonBody: "{}" }],
      ["non-string body", { method: "POST", jsonBody: 12 as never }],
      ["oversize code units", { method: "POST", jsonBody: "a".repeat(16385) }],
      ["oversize UTF-8 bytes", { method: "POST", jsonBody: "€".repeat(6000) }],
      ["malformed JSON", { method: "POST", jsonBody: "{" }],
    ];
    for (const [name, overrides] of invalid) {
      const options = { ...baseOptions, ...overrides };
      const expected = referenceValidate(options);
      expect(typeof expected, name).toBe("string");
      await expect(checkPaymentChallenge(options)).rejects.toThrow(
        expected as string,
      );
    }
    const ok = referenceValidate(baseOptions);
    expect(ok).toEqual({
      chain: CHAINS.testnet,
      expectedPayTo: PAY_TO,
      method: "GET",
    });
    const accepted = {
      ...baseOptions,
      expectedNetwork: "2366",
      expectedPayTo: PAY_TO.toUpperCase().replace("0X", "0x"),
      method: "POST" as const,
      jsonBody: '{"a":"' + "€".repeat(1600) + '"}',
    };
    expect(referenceValidate(accepted)).toEqual({
      chain: CHAINS.mainnet,
      expectedPayTo: PAY_TO,
      method: "POST",
    });
    const acceptedReport = await runWithResponse(200, null, accepted);
    expect(acceptedReport.code).toBe("not_payment_required");
    expect(acceptedReport.status).toBe(200);
  });

  test("classifies HTTP status and canonical base64 / UTF-8 boundaries", async () => {
    const validHeader = challengeHeader({
      x402Version: 2,
      accepts: [goodAccepts()],
    });
    // A valid JSON challenge padded with trailing spaces so base64 emits "="
    // or "=="; flipping the unused padding bits keeps the decoded bytes
    // identical while breaking canonical base64 strictly.
    const json = JSON.stringify({ x402Version: 2, accepts: [goodAccepts()] });
    // Pad so the UTF-8 byte length is not a multiple of 3 (base64 emits "=").
    const pad = Buffer.byteLength(json, "utf8") % 3 === 2 ? 2 : 1;
    const canonicalPadded = referenceBase64Encode(
      new TextEncoder().encode(json + " ".repeat(pad)),
    );
    const nonCanonicalPadded = nonCanonicalPaddingVariant(canonicalPadded);
    expect(nonCanonicalPadded).not.toBe(canonicalPadded);
    expect(Buffer.from(nonCanonicalPadded, "base64")).toEqual(
      Buffer.from(canonicalPadded, "base64"),
    );
    expect(referenceBase64Decode(nonCanonicalPadded)).toBeUndefined();
    expect(referenceBase64Encode(referenceBase64Decode(canonicalPadded)!)).toBe(
      canonicalPadded,
    );
    const cases: [number, string | null][] = [
      [200, null],
      [299, validHeader],
      [300, null],
      [301, validHeader],
      [399, null],
      [400, null],
      [401, null],
      [500, null],
      [402, null],
      [402, ""],
      [402, "not-base64!"],
      [402, "abc"], // length % 4 !== 0
      [402, "AAAA"], // valid base64, non-JSON bytes
      [402, "AB=="], // non-canonical padding bits
      [402, "AAB="], // non-canonical padding bits
      [402, canonicalPadded], // valid JSON with canonical padding
      [402, nonCanonicalPadded], // identical bytes, non-canonical padding bits
      [402, referenceBase64Encode(new Uint8Array([0xff, 0xfe, 0xfd]))], // invalid UTF-8
      [402, challengeHeader([])],
      [402, challengeHeader("text")],
      [402, challengeHeader({ x402Version: 1, accepts: [goodAccepts()] })],
      [402, challengeHeader({ x402Version: 2 })],
      [402, challengeHeader({ x402Version: 2, accepts: [] })],
      [
        402,
        challengeHeader({
          x402Version: 2,
          accepts: Array.from({ length: 101 }, () => goodAccepts()),
        }),
      ],
      [402, validHeader],
    ];
    for (const [status, header] of cases) {
      const expected = referenceResponseVerdict(
        status,
        header,
        CHAINS.testnet,
        baseOptions.expectedAmount,
        PAY_TO,
      );
      const actual = await runWithResponse(status, header);
      expect(actual.ok).toBe(expected.code === "ok");
      expect(actual.scope).toBe("unpaid-challenge-only");
      expect(actual.code).toBe(expected.code);
      expect(actual.status).toBe(status);
      expect(actual.alternatives).toEqual(expected.alternatives);
      expect(actual.matchedIndex).toBe(expected.matchedIndex);
    }
  });

  test("classifies every accepts defect in the declared priority order", async () => {
    const defects: [Record<string, unknown>, Code][] = [
      [{ amount: "0" }, "invalid_challenge"],
      [{ amount: "01" }, "invalid_challenge"],
      [{ payTo: ZERO_ADDRESS }, "invalid_challenge"],
      [{ asset: "0x1234" }, "invalid_challenge"],
      [{ maxTimeoutSeconds: 0 }, "invalid_challenge"],
      [{ maxTimeoutSeconds: 1.5 }, "invalid_challenge"],
      [{ scheme: "upto" }, "protocol_mismatch"],
      [{ network: CHAINS.mainnet.network }, "network_mismatch"],
      [{ asset: CHAINS.mainnet.asset }, "asset_mismatch"],
      [{ amount: "1000000000000001" }, "amount_mismatch"],
      [{ payTo: OTHER_ADDRESS }, "recipient_mismatch"],
    ];
    for (const [override, code] of defects) {
      const header = challengeHeader({
        x402Version: 2,
        accepts: [goodAccepts(override)],
      });
      const expected = referenceHeaderVerdict(
        header,
        CHAINS.testnet,
        baseOptions.expectedAmount,
        PAY_TO,
      );
      expect(expected.code).toBe(code);
      const actual = await runWithResponse(402, header);
      expect(actual.code).toBe(code);
      expect(actual.alternatives).toEqual(expected.alternatives);
    }
    // Case-insensitive address comparison is allowed; first ok wins.
    const mixed = challengeHeader({
      x402Version: 2,
      accepts: [
        goodAccepts({ payTo: OTHER_ADDRESS }),
        goodAccepts({
          asset: CHAINS.testnet.asset.toUpperCase().replace("0X", "0x"),
        }),
        goodAccepts({ scheme: "upto" }),
      ],
    });
    const expected = referenceHeaderVerdict(
      mixed,
      CHAINS.testnet,
      baseOptions.expectedAmount,
      PAY_TO,
    );
    expect(expected.code).toBe("ok");
    expect(expected.matchedIndex).toBe(1);
    const actual = await runWithResponse(402, mixed);
    expect(actual.code).toBe("ok");
    expect(actual.matchedIndex).toBe(1);
    expect(actual.alternatives).toEqual(expected.alternatives);
  });

  test("agrees with the model across deterministic challenge histories", async () => {
    let seed = 0x2026_1226;
    const next = (modulus: number): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed % modulus;
    };
    const statuses = [200, 300, 399, 402, 500];
    const overrides: Record<string, unknown>[] = [
      {},
      { amount: "0" },
      { amount: "1" },
      { scheme: "upto" },
      { network: CHAINS.mainnet.network },
      { asset: CHAINS.mainnet.asset },
      { payTo: OTHER_ADDRESS },
      { maxTimeoutSeconds: 0 },
      { asset: "0xzz" },
    ];
    for (let step = 0; step < 180; step += 1) {
      const status = statuses[next(statuses.length)]!;
      const mode = next(7);
      let header: string | null = null;
      if (mode === 1) header = "AB==";
      else if (mode === 2)
        header = challengeHeader({ x402Version: 2 - next(2) });
      else if (mode >= 3) {
        const count = 1 + next(4);
        const accepts = Array.from({ length: count }, () => {
          const o = overrides[next(overrides.length)]!;
          return goodAccepts(o);
        });
        header = challengeHeader({ x402Version: 2, accepts });
      }
      const expected = referenceResponseVerdict(
        status,
        header,
        CHAINS.testnet,
        baseOptions.expectedAmount,
        PAY_TO,
      );
      const actual = await runWithResponse(status, header);
      expect(actual.code, `step ${step}`).toBe(expected.code);
      expect(actual.ok, `step ${step}`).toBe(expected.code === "ok");
      expect(actual.alternatives, `step ${step}`).toEqual(
        expected.alternatives,
      );
      expect(actual.matchedIndex, `step ${step}`).toBe(expected.matchedIndex);
      expect(formatPaymentChallenge(actual), `step ${step}`).toBe(
        referenceFormat(actual),
      );
    }
  });

  test("preserves fetch init invariants, cancellation precedence and cleanup", async () => {
    const captured: RequestInit[] = [];
    const happy = await checkPaymentChallenge(
      { ...baseOptions, method: "POST", jsonBody: '{"hello":"world"}' },
      async (url, init) => {
        captured.push(init);
        expect(url).toBe(baseOptions.url);
        return new Response(null, {
          status: 402,
          headers: {
            "payment-required": challengeHeader({
              x402Version: 2,
              accepts: [goodAccepts()],
            }),
          },
        });
      },
    );
    expect(happy.code).toBe("ok");
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      method: "POST",
      credentials: "omit",
      redirect: "manual",
      cache: "no-store",
      body: '{"hello":"world"}',
    });
    expect(captured[0]!.headers).toMatchObject({
      Accept: "application/json",
      "Content-Type": "application/json",
      "Cache-Control": "no-cache, no-store",
    });
    expect(formatPaymentChallenge(happy)).toBe(referenceFormat(happy));

    const pre = new AbortController();
    pre.abort("SECRET-PRE");
    let preCalls = 0;
    const preReport = await checkPaymentChallenge(
      { ...baseOptions, signal: pre.signal },
      async () => {
        preCalls++;
        return new Response();
      },
    );
    expect(preReport.code).toBe("cancelled");
    expect(preCalls).toBe(0);
    expect(JSON.stringify(preReport)).not.toContain("SECRET-PRE");

    const live = new AbortController();
    let lateResolve!: (response: Response) => void;
    const pending = checkPaymentChallenge(
      { ...baseOptions, signal: live.signal },
      async () =>
        new Promise<Response>((resolve) => {
          lateResolve = resolve;
        }),
    );
    live.abort(new Error("SECRET-LIVE"));
    const liveReport = await pending;
    expect(liveReport.code).toBe("cancelled");
    expect(JSON.stringify(liveReport)).not.toContain("SECRET-LIVE");
    lateResolve(
      new Response(null, {
        status: 402,
        headers: {
          "payment-required": challengeHeader({
            x402Version: 2,
            accepts: [goodAccepts()],
          }),
        },
      }),
    );
    await Promise.resolve();

    const timeoutReport = await checkPaymentChallenge(
      { ...baseOptions, timeoutMs: 10 },
      async () => new Promise<Response>(() => {}),
    );
    expect(timeoutReport.code).toBe("timeout");
    expect(timeoutReport.status).toBeUndefined();
    expect(formatPaymentChallenge(timeoutReport)).toBe(
      referenceFormat(timeoutReport),
    );
  });
});
