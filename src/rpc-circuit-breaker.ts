/**
 * Multi-RPC Endpoint Failover and Circuit Breaker Manager
 * Coordinates endpoint health checks, consecutive error tripping, and automatic fallback.
 */

export interface RpcEndpoint {
  url: string;
  weight?: number;
  failureCount: number;
  lastFailureTime: number;
  isHealthy: boolean;
}

export interface CircuitBreakerConfig {
  failureThreshold: number;
  cooldownPeriodMs: number;
}

export class RpcCircuitBreakerManager {
  private readonly endpoints: RpcEndpoint[];
  private readonly byUrl = new Map<string, RpcEndpoint>();
  private currentIndex: number = 0;
  private readonly config: CircuitBreakerConfig;

  constructor(urls: string[], config?: Partial<CircuitBreakerConfig>) {
    if (!Array.isArray(urls))
      throw new Error("RPC endpoints must be an array of nonempty strings");
    if (urls.length === 0) throw new Error("At least one RPC URL is required");
    // 记录成败以 URL 为键；重复配置必须共用同一熔断状态，不能留下健康影子。
    for (const url of urls) {
      if (typeof url !== "string" || !url.trim())
        throw new Error("RPC endpoints must be nonempty strings");
      if (this.byUrl.has(url)) continue;
      this.byUrl.set(url, {
        url,
        failureCount: 0,
        lastFailureTime: 0,
        isHealthy: true,
      });
    }
    // Scan in first-seen order and record outcomes on the same circuit objects.
    this.endpoints = [...this.byUrl.values()];
    this.config = {
      failureThreshold: config?.failureThreshold ?? 3,
      cooldownPeriodMs: config?.cooldownPeriodMs ?? 30000,
    };
    if (
      !Number.isSafeInteger(this.config.failureThreshold) ||
      this.config.failureThreshold < 1 ||
      !Number.isFinite(this.config.cooldownPeriodMs) ||
      this.config.cooldownPeriodMs <= 0
    )
      throw new Error("Invalid circuit breaker limits");
  }

  public getActiveEndpoint(now: number = Date.now()): string {
    if (!Number.isFinite(now)) throw new Error("Invalid circuit breaker clock");
    for (let i = 0; i < this.endpoints.length; i++) {
      const ep = this.endpoints[i];
      if (!ep) continue;

      // Check if cooldown period elapsed
      if (
        !ep.isHealthy &&
        now - ep.lastFailureTime > this.config.cooldownPeriodMs
      ) {
        ep.isHealthy = true;
        ep.failureCount = 0;
      }

      if (ep.isHealthy) {
        this.currentIndex = i;
        return ep.url;
      }
    }

    throw new Error("All RPC circuits are open");
  }

  public recordSuccess(url: string): void {
    const ep = this.byUrl.get(url);
    if (ep) {
      ep.failureCount = 0;
      ep.isHealthy = true;
    }
  }

  public recordFailure(url: string, now: number = Date.now()): void {
    const ep = this.byUrl.get(url);
    if (!ep) return;

    if (!Number.isFinite(now)) throw new Error("Invalid circuit breaker clock");
    // 同一连续失败段不能被较早时间缩短冷却；成功/恢复清零后以新观察重新起算。
    ep.lastFailureTime =
      ep.failureCount === 0 ? now : Math.max(ep.lastFailureTime, now);
    ep.failureCount++;

    if (ep.failureCount >= this.config.failureThreshold) {
      ep.isHealthy = false;
      this.currentIndex = (this.currentIndex + 1) % this.endpoints.length;
    }
  }

  public getStatus() {
    return this.endpoints.map((e) => ({
      url: e.url,
      isHealthy: e.isHealthy,
      failures: e.failureCount,
    }));
  }
}
