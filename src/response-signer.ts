import { createHash, createHmac, timingSafeEqual } from "node:crypto";
/**
 * Cryptographic Receipt & Response Attestation Signer for x402 payment responses.
 * Provides shared-secret integrity authentication of HTTP response metadata
 * and settled transaction proofs.
 */

export interface ResponseReceipt {
  paymentTxHash: string;
  requestId: string;
  timestampMs: number;
  statusCode: number;
  bodyHash: string;
  signature: string;
}

export interface ResponseSignerOptions {
  signingSecret: string;
  keyId?: string;
}

// JSON 会把非有限数编码为 null；签名和验证须共同约束状态，避免不同值共用 MAC。
function isHttpStatusCode(status: number): boolean {
  return Number.isInteger(status) && status >= 100 && status <= 599;
}

const isReceiptIdentifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_.:~-]{1,256}$/.test(value);

// 签发和时效检查使用同一毫秒时间范围，避免NaN让未来/过期比较同时失效。
const isReceiptTimestamp = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 0;

// UTF-8 replaces unpaired surrogates with U+FFFD, so distinct strings would
// otherwise produce the same body hash and verify against the same receipt.
function isWellFormedContent(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export class ResponseSigner {
  private secret: string;
  private keyId: string;

  constructor(options: ResponseSignerOptions) {
    // 校验和安装同一个密钥值，避免有状态 getter 在校验后替换为短密钥。
    const signingSecret = options.signingSecret;
    const keyId = options.keyId ?? "kite-receipt-k1";
    if (
      typeof signingSecret !== "string" ||
      Buffer.byteLength(signingSecret) < 32
    ) {
      throw new Error("signingSecret must be at least 32 bytes");
    }
    if (!isReceiptIdentifier(keyId)) {
      throw new Error("Invalid receipt identifier");
    }
    this.secret = signingSecret;
    this.keyId = keyId;
  }

  /**
   * Generates a deterministic hash of the response payload.
   */
  public hashContent(content: string): string {
    if (typeof content === "string" && !isWellFormedContent(content))
      throw new Error("Response content must be well-formed Unicode");
    return "0x" + createHash("sha256").update(content).digest("hex");
  }

  /**
   * Signs response receipt and returns structured receipt object and header value.
   */
  public signReceipt(
    paymentTxHash: string,
    requestId: string,
    statusCode: number,
    responseBody: string,
  ): { receipt: ResponseReceipt; headerValue: string } {
    if (!isHttpStatusCode(statusCode))
      throw new Error("Invalid receipt HTTP status");
    if (!isReceiptIdentifier(paymentTxHash) || !isReceiptIdentifier(requestId))
      throw new Error("Invalid receipt identifier");
    const timestampMs = Date.now();
    if (!isReceiptTimestamp(timestampMs))
      throw new Error("Invalid receipt clock");
    const bodyHash = this.hashContent(responseBody);
    const signature = this.mac(
      paymentTxHash,
      requestId,
      statusCode,
      bodyHash,
      timestampMs,
    );

    const receipt: ResponseReceipt = {
      paymentTxHash,
      requestId,
      timestampMs,
      statusCode,
      bodyHash,
      signature,
    };

    const headerValue = `keyId="${this.keyId}", tx="${paymentTxHash}", req="${requestId}", ts="${timestampMs}", bhash="${bodyHash}", sig="${signature}"`;

    return { receipt, headerValue };
  }

  /**
   * Verifies receipt authenticity.
   */
  public verifyReceipt(
    receipt: ResponseReceipt,
    responseBody: string,
    maxAgeMs: number = 300_000,
  ): boolean {
    if (!receipt || typeof receipt !== "object") return false;
    // getter 可能逐次变化；时效、内容和 MAC 必须基于同一份回执快照。
    const snapshot: ResponseReceipt = {
      paymentTxHash: receipt.paymentTxHash,
      requestId: receipt.requestId,
      timestampMs: receipt.timestampMs,
      statusCode: receipt.statusCode,
      bodyHash: receipt.bodyHash,
      signature: receipt.signature,
    };
    const now = Date.now();
    if (
      typeof responseBody !== "string" ||
      !isWellFormedContent(responseBody) ||
      !isReceiptIdentifier(snapshot.paymentTxHash) ||
      !isReceiptIdentifier(snapshot.requestId) ||
      typeof snapshot.bodyHash !== "string" ||
      typeof snapshot.signature !== "string" ||
      !isHttpStatusCode(snapshot.statusCode) ||
      !Number.isFinite(maxAgeMs) ||
      maxAgeMs < 0 ||
      !isReceiptTimestamp(now) ||
      !isReceiptTimestamp(snapshot.timestampMs) ||
      snapshot.timestampMs > now ||
      now - snapshot.timestampMs > maxAgeMs
    ) {
      return false; // 状态或时效不合法时，不能认证为有效回执。
    }

    const computedBodyHash = this.hashContent(responseBody);
    if (computedBodyHash !== snapshot.bodyHash) {
      return false; // Body mismatch
    }

    const expected = this.mac(
      snapshot.paymentTxHash,
      snapshot.requestId,
      snapshot.statusCode,
      computedBodyHash,
      snapshot.timestampMs,
    );
    if (!/^hmac_[a-f0-9]{64}$/.test(snapshot.signature)) return false;
    return timingSafeEqual(
      Buffer.from(expected),
      Buffer.from(snapshot.signature),
    );
  }
  private mac(
    tx: string,
    requestId: string,
    status: number,
    hash: string,
    time: number,
  ): string {
    return (
      "hmac_" +
      createHmac("sha256", this.secret)
        .update(
          JSON.stringify([
            "kite-receipt-v1",
            this.keyId,
            tx,
            requestId,
            status,
            hash,
            time,
          ]),
        )
        .digest("hex")
    );
  }
}
