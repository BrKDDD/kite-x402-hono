/**
 * Structured Compliance Audit Trail and Latency Trace Emitter
 * Records in-memory diagnostic traces (not tamper-evident audit proofs) for payment authorizations and facilitator requests.
 */

const auditEventTypes = [
  "PAYMENT_AUTH",
  "PAYMENT_VERIFIED",
  "PAYMENT_SETTLED",
  "AUTH_FAILED",
] as const;

export interface AuditEventTrace {
  traceId: string;
  eventType: (typeof auditEventTypes)[number];
  timestamp: string;
  payerAddress?: string;
  amountUnits?: string;
  network?: string;
  latencyMs: number;
  metadata?: Record<string, any>;
}

export class AuditTraceEmitter {
  private traces: AuditEventTrace[] = [];
  private readonly maxTraces: number;

  constructor(maxTraces: number = 500) {
    if (!Number.isSafeInteger(maxTraces) || maxTraces < 1)
      throw new Error("Invalid trace limit");
    this.maxTraces = maxTraces;
  }

  public emit(event: Omit<AuditEventTrace, "timestamp">): AuditEventTrace {
    const fullEvent: AuditEventTrace = {
      ...event,
      timestamp: new Date().toISOString(),
    };
    // 声明字段也可能来自原型 getter 或不可枚举属性；校验和保存使用同一次读取。
    for (const field of [
      "traceId",
      "eventType",
      "latencyMs",
      "payerAddress",
      "amountUnits",
      "network",
      "metadata",
    ] as const) {
      if (!Object.hasOwn(fullEvent, field)) {
        const value = event[field];
        // 缺省可选字段保持缺省，已有自有字段（包括 undefined）不回退到原型。
        if (value !== undefined)
          Object.defineProperty(fullEvent, field, {
            value,
            enumerable: true,
            configurable: true,
            writable: true,
          });
      }
    }
    if (
      typeof fullEvent.traceId !== "string" ||
      fullEvent.traceId.trim().length === 0
    ) {
      throw new Error("Invalid traceId");
    }
    if (!Number.isFinite(fullEvent.latencyMs) || fullEvent.latencyMs < 0) {
      throw new Error("Invalid trace latency");
    }
    if (!auditEventTypes.includes(fullEvent.eventType)) {
      throw new Error("Invalid eventType");
    }

    const stored = structuredClone(fullEvent);
    this.traces.push(stored);
    if (this.traces.length > this.maxTraces) {
      this.traces.shift();
    }

    return structuredClone(stored);
  }

  public getTraces(): readonly AuditEventTrace[] {
    return structuredClone(this.traces);
  }

  public clear(): void {
    this.traces = [];
  }
}
