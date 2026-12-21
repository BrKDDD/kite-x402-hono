/**
 * Structured Compliance Audit Trail and Latency Trace Emitter
 * Records in-memory diagnostic traces (not tamper-evident audit proofs) for payment authorizations and facilitator requests.
 */

export interface AuditEventTrace {
  traceId: string;
  eventType:
    | "PAYMENT_AUTH"
    | "PAYMENT_VERIFIED"
    | "PAYMENT_SETTLED"
    | "AUTH_FAILED";
  timestamp: string;
  payerAddress?: string;
  amountUnits?: string;
  network?: string;
  latencyMs: number;
  metadata?: Record<string, any>;
}

export class AuditTraceEmitter {
  private traces: AuditEventTrace[] = [];
  private nextTraceIndex = 0;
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

    const stored = structuredClone(fullEvent);
    if (this.traces.length < this.maxTraces) {
      this.traces.push(stored);
    } else {
      // 满缓冲区只覆盖最旧槽位；保留条数再大，也不移动其余诊断事件。
      this.traces[this.nextTraceIndex] = stored;
      this.nextTraceIndex = (this.nextTraceIndex + 1) % this.maxTraces;
    }

    return structuredClone(stored);
  }

  public getTraces(): readonly AuditEventTrace[] {
    // 游标仅影响内部槽位；对外仍按插入顺序返回一份完整的独立深拷贝。
    const ordered =
      this.nextTraceIndex === 0
        ? this.traces
        : this.traces
            .slice(this.nextTraceIndex)
            .concat(this.traces.slice(0, this.nextTraceIndex));
    return structuredClone(ordered);
  }

  public clear(): void {
    this.traces = [];
    this.nextTraceIndex = 0;
  }
}
