export interface RateLimitBackend {
  get(key: string): Promise<number | null>;
  increment(key: string, ttlSeconds: number): Promise<number>;
}

export type EdgeClock = () => number;

/**
 * Fixed-window edge throttler with per-client rollback protection.
 *
 * Invariants:
 * - valid counter responses commit a window high-water mark that never falls.
 *   Overlapping calls also share their greatest observed window until all of
 *   them settle, so a rollback cannot select an earlier active window key.
 * - capacity is fail-closed: a new client is denied while the map is full.
 *   Evicting an incumbent would drop its high-water mark and reopen the exact
 *   rollback bypass this class exists to prevent (same reasoning as PR #151).
 * - the clock must be a non-negative safe integer (milliseconds), so a garbage
 *   reading cannot poison a client's high-water mark.
 */
export class EdgeRateThrottler {
  private backend: RateLimitBackend;
  private maxRequests: number;
  private windowSeconds: number;
  private clock: EdgeClock;
  private windowMs: number;
  private highWaterByClient = new Map<string, number>();
  private inFlightNewClients = new Map<string, number>();
  private inFlightWindowsByClient = new Map<
    string,
    { peakWindow: number; pending: number }
  >();
  private readonly maxTrackedClients: number;

  constructor(
    backend: RateLimitBackend,
    maxRequests = 60,
    windowSeconds = 60,
    clock: EdgeClock = () => Date.now(),
    maxTrackedClients = 10_000,
  ) {
    if (
      !Number.isSafeInteger(maxRequests) ||
      maxRequests < 1 ||
      !Number.isSafeInteger(windowSeconds) ||
      windowSeconds < 1 ||
      typeof clock !== "function" ||
      !Number.isSafeInteger(maxTrackedClients) ||
      maxTrackedClients < 1
    )
      throw new Error("Invalid edge limits");
    const windowMs = windowSeconds * 1000;
    if (!Number.isSafeInteger(windowMs)) throw new Error("Invalid edge limits");
    this.backend = backend;
    this.maxRequests = maxRequests;
    this.windowSeconds = windowSeconds;
    this.clock = clock;
    this.windowMs = windowMs;
    this.maxTrackedClients = maxTrackedClients;
  }

  public async isAllowed(
    clientId: string,
  ): Promise<{ allowed: boolean; remaining: number }> {
    // Array.join coerces non-strings and treats null/undefined like ""; reject
    // them so distinct identities cannot collapse into one backend counter key.
    if (typeof clientId !== "string" || clientId.trim().length === 0)
      throw new Error("Invalid edge client identifier");
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0)
      throw new Error("Invalid edge clock");

    const wallWindow = Math.floor(now / this.windowMs);
    const previous = this.highWaterByClient.get(clientId);
    let reservedNew = false;
    if (previous === undefined) {
      if (
        !this.inFlightNewClients.has(clientId) &&
        this.highWaterByClient.size + this.inFlightNewClients.size >=
          this.maxTrackedClients
      )
        return { allowed: false, remaining: 0 };
      this.inFlightNewClients.set(
        clientId,
        (this.inFlightNewClients.get(clientId) ?? 0) + 1,
      );
      reservedNew = true;
    }
    const active = this.inFlightWindowsByClient.get(clientId);
    const window = Math.max(
      wallWindow,
      previous ?? wallWindow,
      active?.peakWindow ?? wallWindow,
    );
    // 后端响应未返回也属于在途观察；同客户端的后续请求不能退回另一个窗口键。
    this.inFlightWindowsByClient.set(clientId, {
      peakWindow: window,
      pending: (active?.pending ?? 0) + 1,
    });

    const key = ["ratelimit", this.windowSeconds, window, clientId].join(":");
    try {
      const count = await this.backend.increment(key, this.windowSeconds);
      if (!Number.isSafeInteger(count) || count < 1)
        throw new Error("Backend must atomically return a positive counter");
      const latest = this.highWaterByClient.get(clientId);
      this.highWaterByClient.set(
        clientId,
        latest === undefined ? window : Math.max(latest, window),
      );
      this.inFlightNewClients.delete(clientId);
      const allowed = count <= this.maxRequests;
      return {
        allowed,
        remaining: Math.max(0, this.maxRequests - count),
      };
    } catch (error) {
      // Surface backend failures without committing a high-water mark; the
      // finally block below still releases all in-flight reservations.
      throw error instanceof Error
        ? error
        : new Error("Backend increment failed");
    } finally {
      // 整组重叠调用结束才释放临时峰值，包含抛错或返回无效计数的路径。
      const active = this.inFlightWindowsByClient.get(clientId);
      if (active) {
        active.pending -= 1;
        if (active.pending === 0) this.inFlightWindowsByClient.delete(clientId);
      }
      if (reservedNew) {
        const pending = this.inFlightNewClients.get(clientId);
        if (pending !== undefined) {
          if (pending <= 1) this.inFlightNewClients.delete(clientId);
          else this.inFlightNewClients.set(clientId, pending - 1);
        }
      }
    }
  }
}
