/**
 * Facilitator and upstream deep readiness probe for high-availability x402 services.
 * Probes the Kite facilitator and upstream API connectivity with TTL caching,
 * latency measurement, and health aggregation to prevent probe stampedes.
 */

/** Maximum delay accepted by setTimeout before it overflows to an immediate timeout. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * A timeout is valid when it is finite, positive, and safe to hand to setTimeout.
 * Cache TTLs are compared as plain time deltas, so only request deadlines need the upper bound.
 */
function isValidTimeout(ms: number): boolean {
  return Number.isFinite(ms) && ms > 0 && ms <= MAX_TIMER_DELAY_MS;
}

export interface ProbeTarget {
  name: string;
  url: string;
  /** 请求截止毫秒，须为有限正数且不超过2147483647，避免定时器溢出。 */
  timeoutMs?: number;
}

export interface TargetHealth {
  name: string;
  healthy: boolean;
  latencyMs: number;
  statusCode?: number;
  error?: string;
}

export interface ReadinessSnapshot {
  status: "UP" | "DEGRADED" | "DOWN";
  timestamp: number;
  cached: boolean;
  targets: Record<string, TargetHealth>;
}

export interface ReadinessProbeOptions {
  /** How long to cache probe results in milliseconds to prevent hammering remotes. Default: 5,000ms */
  cacheTtlMs?: number;
  /** Request timeout in milliseconds: positive and at most 2,147,483,647. Default: 3,000ms. */
  timeoutMs?: number;
}

function discardBody(response: Response): void {
  // A fetch adapter may throw while accessing or cancelling an unused body.
  // Cleanup must not prevent GET fallback or replace an HTTP result.
  try {
    void response.body?.cancel()?.catch(() => {});
  } catch {
    // Best effort only.
  }
}

export class ReadinessProbe {
  private inFlight: Promise<ReadinessSnapshot> | undefined;
  private lastSnapshot: ReadinessSnapshot | null = null;
  private cachedAt = 0;
  private readonly cacheTtlMs: number;
  private readonly defaultTimeoutMs: number;
  private readonly targets: ProbeTarget[] = [];
  private targetRevision = 0;

  constructor(options: ReadinessProbeOptions = {}) {
    const cacheTtlMs = options.cacheTtlMs ?? 5_000;
    const timeoutMs = options.timeoutMs ?? 3_000;
    if (
      !Number.isFinite(cacheTtlMs) ||
      cacheTtlMs <= 0 ||
      !isValidTimeout(timeoutMs)
    )
      throw new Error("Invalid probe limits");
    this.cacheTtlMs = cacheTtlMs;
    this.defaultTimeoutMs = timeoutMs;
  }

  addTarget(target: ProbeTarget): this {
    const snapshot = { ...target };
    const timeout = snapshot.timeoutMs ?? this.defaultTimeoutMs;
    if (!isValidTimeout(timeout)) throw new Error("Invalid target timeout");
    if (this.targets.some((existing) => existing.name === snapshot.name))
      throw new Error("Duplicate readiness target name");
    this.lastSnapshot = null;
    // 新调用不能复用旧目标集的在途探测；旧调用仍可完成自己的快照。
    this.targetRevision++;
    this.inFlight = undefined;
    this.targets.push(snapshot);
    return this;
  }

  private async probeTarget(target: ProbeTarget): Promise<TargetHealth> {
    const timeout = target.timeoutMs ?? this.defaultTimeoutMs;
    // 耗时不使用可被系统校时调整的墙上时钟；快照timestamp仍保留Unix时间语义。
    const start = performance.now();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      // 实际探测必须获取当前状态，避免 HTTP 缓存绕过本地 TTL 和强制刷新。
      const request = (method: "HEAD" | "GET") =>
        fetch(target.url, {
          method,
          signal: controller.signal,
          redirect: "error",
          cache: "no-store",
          headers: { "Cache-Control": "no-cache" },
        });
      let response = await request("HEAD");
      if ([405, 501].includes(response.status)) {
        discardBody(response);
        response = await request("GET");
      }
      discardBody(response);
      const latencyMs = performance.now() - start;

      // Status codes < 500 indicate the service is responsive (even 402/404 proves connectivity)
      const healthy = response.status < 500;
      return {
        name: target.name,
        healthy,
        latencyMs,
        statusCode: response.status,
      };
    } catch {
      return {
        name: target.name,
        healthy: false,
        latencyMs: performance.now() - start,
        error: "Probe request failed",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async check(force: boolean = false): Promise<ReadinessSnapshot> {
    if (this.inFlight) return structuredClone(await this.inFlight);
    if (
      !force &&
      this.lastSnapshot &&
      performance.now() - this.cachedAt < this.cacheTtlMs
    ) {
      return structuredClone({ ...this.lastSnapshot, cached: true });
    }
    const run = this.checkOnce();
    this.inFlight = run;
    try {
      return structuredClone(await run);
    } finally {
      if (this.inFlight === run) this.inFlight = undefined;
    }
  }
  private async checkOnce(): Promise<ReadinessSnapshot> {
    const now = Date.now();
    const revision = this.targetRevision;
    const targets = [...this.targets];

    const results = await Promise.all(targets.map((t) => this.probeTarget(t)));
    // Preserve reserved target names as ordinary data keys.
    const targetMap: Record<string, TargetHealth> = Object.create(null);
    let allHealthy = true;
    let anyHealthy = false;

    for (const res of results) {
      targetMap[res.name] = res;
      if (res.healthy) {
        anyHealthy = true;
      } else {
        allHealthy = false;
      }
    }

    let status: "UP" | "DEGRADED" | "DOWN" = "UP";
    if (targets.length > 0) {
      if (allHealthy) {
        status = "UP";
      } else if (anyHealthy) {
        status = "DEGRADED";
      } else {
        status = "DOWN";
      }
    }

    const snapshot: ReadinessSnapshot = {
      status,
      timestamp: now,
      cached: false,
      targets: targetMap,
    };

    // 目标变更后完成的旧批次不能恢复过时缓存，也不能覆盖较新的结果。
    if (revision === this.targetRevision) {
      this.lastSnapshot = snapshot;
      this.cachedAt = performance.now();
    }
    return snapshot;
  }
}
