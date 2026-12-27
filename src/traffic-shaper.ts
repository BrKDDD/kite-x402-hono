/**
 * Traffic Shaper and Priority Queue Coordinator
 * Manages burst smoothing, prioritized execution, and concurrency control for x402 endpoints.
 */

export interface QueuedRequest<T = any> {
  timer?: ReturnType<typeof setTimeout>;
  id: string;
  priority: number; // Higher number = higher priority
  timestamp: number;
  execute: () => Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: any) => void;
}

export interface TrafficShaperConfig {
  maxConcurrency: number;
  maxQueueDepth: number;
  defaultPriority?: number;
  /** 排队超时毫秒；0 禁用，最大 2147483647，避免运行时溢出后改为 1 毫秒。 */
  queueTimeoutMs?: number;
}

type PendingRequest<T = any> = QueuedRequest<T> & {
  deadline?: number;
  detachAbort?: () => void;
};

export class TrafficShaper {
  private activeCount: number = 0;
  private queue: PendingRequest[] = [];
  // Lower bound on pending deadlines. A dequeue can leave an early check.
  private nextExpiryCheck = Infinity;
  private readonly config: Required<TrafficShaperConfig>;

  constructor(config: TrafficShaperConfig) {
    // 每项只读取一次，校验和安装同一份值；保留无效字段的原短路顺序。
    const maxConcurrency = config.maxConcurrency;
    if (!Number.isSafeInteger(maxConcurrency) || maxConcurrency < 1)
      throw new Error("Invalid queue limits");
    const maxQueueDepth = config.maxQueueDepth;
    if (!Number.isSafeInteger(maxQueueDepth) || maxQueueDepth < 0)
      throw new Error("Invalid queue limits");
    const defaultPriority = config.defaultPriority ?? 10;
    if (!Number.isFinite(defaultPriority))
      throw new Error("Invalid queue limits");
    const queueTimeoutMs = config.queueTimeoutMs ?? 30000;
    if (
      !Number.isFinite(queueTimeoutMs) ||
      queueTimeoutMs < 0 ||
      queueTimeoutMs > 2147483647
    )
      throw new Error("Invalid queue limits");
    this.config = {
      maxConcurrency,
      maxQueueDepth,
      defaultPriority,
      queueTimeoutMs,
    };
  }

  public get stats() {
    return {
      active: this.activeCount,
      queued: this.queue.length,
      capacity: this.config.maxConcurrency,
      maxQueue: this.config.maxQueueDepth,
    };
  }

  public async schedule<T>(
    fn: () => Promise<T>,
    priority?: number,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const prio = priority ?? this.config.defaultPriority;
    if (!Number.isFinite(prio)) throw new Error("Invalid priority");

    if (this.activeCount < this.config.maxConcurrency) {
      this.activeCount++;
      try {
        return await fn();
      } finally {
        this.activeCount--;
        this.processNext();
      }
    }

    if (this.queue.length >= this.config.maxQueueDepth) {
      this.reclaimExpired();
      if (this.queue.length >= this.config.maxQueueDepth)
        throw new Error(
          `TrafficShaper queue overflow (depth: ${this.queue.length})`,
        );
    }

    return new Promise<T>((resolve, reject) => {
      const item: PendingRequest<T> = {
        id: Math.random().toString(36).substring(2, 9),
        priority: prio,
        timestamp: Date.now(),
        execute: fn,
        resolve,
        reject,
      };

      // Insert sorted by priority descending
      const insertIdx = this.queue.findIndex((q) => q.priority < prio);
      if (insertIdx === -1) {
        this.queue.push(item);
      } else {
        this.queue.splice(insertIdx, 0, item);
      }

      if (this.config.queueTimeoutMs > 0) {
        item.deadline = performance.now() + this.config.queueTimeoutMs;
        this.nextExpiryCheck = Math.min(this.nextExpiryCheck, item.deadline);
        item.timer = setTimeout(() => {
          const idx = this.queue.indexOf(item);
          if (idx !== -1) {
            this.queue.splice(idx, 1);
            this.endWait(item);
            reject(this.queueTimeoutError());
          }
        }, this.config.queueTimeoutMs);
      }

      if (signal) {
        const abort = () => {
          const index = this.queue.indexOf(item);
          if (index === -1) return;
          this.queue.splice(index, 1);
          this.endWait(item);
          reject(signal.reason);
        };
        item.detachAbort = () => signal.removeEventListener("abort", abort);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      }
    });
  }

  private endWait(item: PendingRequest): void {
    clearTimeout(item.timer);
    item.detachAbort?.();
  }

  private reclaimExpired() {
    if (this.nextExpiryCheck === Infinity) return;
    const now = performance.now();
    if (now < this.nextExpiryCheck) return;

    // Priority order can put expired entries anywhere in the queue.
    this.nextExpiryCheck = Infinity;
    this.queue = this.queue.filter((item) => {
      if (item.deadline === undefined) return true;
      if (now >= item.deadline) {
        this.endWait(item);
        item.reject(this.queueTimeoutError());
        return false;
      }
      this.nextExpiryCheck = Math.min(this.nextExpiryCheck, item.deadline);
      return true;
    });
  }

  private queueTimeoutError() {
    return new Error(
      `TrafficShaper request queued timeout (${this.config.queueTimeoutMs}ms)`,
    );
  }

  private async processNext() {
    // 回调可能在返回 Promise 前同步抛错；迭代排空当前空闲槽，避免递归耗尽栈。
    while (
      this.activeCount < this.config.maxConcurrency &&
      this.queue.length > 0
    ) {
      const nextItem = this.queue.shift();
      if (!nextItem) return;
      this.endWait(nextItem);
      // A promise continuation can free a slot before an overdue timer fires.
      if (
        nextItem.deadline !== undefined &&
        performance.now() >= nextItem.deadline
      ) {
        nextItem.reject(this.queueTimeoutError());
        continue;
      }

      this.activeCount++;
      try {
        const res = await nextItem.execute();
        nextItem.resolve(res);
      } catch (err) {
        nextItem.reject(err);
      } finally {
        this.activeCount--;
      }
    }
  }
}
