/**
 * Traffic Shaper and Priority Queue Coordinator
 * Manages burst smoothing, prioritized execution, and concurrency control for x402 endpoints.
 */

import { addAbortListener } from "node:events";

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
    if (
      !Number.isSafeInteger(config.maxConcurrency) ||
      config.maxConcurrency < 1 ||
      !Number.isSafeInteger(config.maxQueueDepth) ||
      config.maxQueueDepth < 0 ||
      !Number.isFinite(config.defaultPriority ?? 10) ||
      !Number.isFinite(config.queueTimeoutMs ?? 30000) ||
      (config.queueTimeoutMs ?? 30000) < 0 ||
      (config.queueTimeoutMs ?? 30000) > 2147483647
    )
      throw new Error("Invalid queue limits");
    this.config = {
      maxConcurrency: config.maxConcurrency,
      maxQueueDepth: config.maxQueueDepth,
      defaultPriority: config.defaultPriority ?? 10,
      queueTimeoutMs: config.queueTimeoutMs ?? 30000,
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

      this.enqueue(item);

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
        // Other users of a shared signal can stop ordinary abort listeners.
        const listener = addAbortListener(signal, abort);
        item.detachAbort = () => listener[Symbol.dispose]();
        if (signal.aborted) abort();
      }
    });
  }

  private enqueue(item: PendingRequest): void {
    const last = this.queue.at(-1);
    if (!last || last.priority >= item.priority) {
      this.queue.push(item);
      return;
    }
    if (item.priority > this.queue[0]!.priority) {
      this.queue.unshift(item);
      return;
    }

    // Find the first strictly lower priority so ties stay in arrival order.
    let lo = 1;
    let hi = this.queue.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.queue[mid]!.priority >= item.priority) lo = mid + 1;
      else hi = mid;
    }
    this.queue.splice(lo, 0, item);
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
