import { expect, test } from "bun:test";
import { RpcCircuitBreakerManager } from "../src/rpc-circuit-breaker.js";

type Action =
  | { kind: "failure"; url: string; now: number }
  | { kind: "success"; url: string }
  | { kind: "select"; now: number }
  | { kind: "snapshot" };

// 参考模型保存每个失败段的观察历史；按需从历史推导健康度，不复制生产计数器/健康标志。
class FailureHistoryModel {
  private readonly failures: Map<string, number[]>;
  constructor(
    urls: string[],
    private readonly threshold: number,
    private readonly cooldown: number,
  ) {
    this.failures = new Map(urls.map((url) => [url, []]));
  }
  apply(action: Action): string | undefined {
    if (action.kind === "snapshot") return;
    if (action.kind === "success") {
      if (this.failures.has(action.url)) this.failures.set(action.url, []);
      return;
    }
    if (action.kind === "failure") {
      const history = this.failures.get(action.url);
      if (!history) return;
      if (!Number.isFinite(action.now))
        throw new Error("Invalid circuit breaker clock");
      history.push(action.now);
      return;
    }
    if (!Number.isFinite(action.now))
      throw new Error("Invalid circuit breaker clock");
    for (const [url, history] of this.failures) {
      const closed = history.length < this.threshold;
      const recovered =
        !closed && action.now - Math.max(...history) > this.cooldown;
      // 选择在首个健康端点停止；未访问的后备端点不能提前恢复或清掉失败段。
      if (closed || recovered) {
        if (recovered) this.failures.set(url, []);
        return url;
      }
    }
    throw new Error("All RPC circuits are open");
  }
  status() {
    return [...this.failures].map(([url, history]) => ({
      url,
      isHealthy: history.length < this.threshold,
      failures: history.length,
    }));
  }
}

function outcome(work: () => string | void) {
  try {
    return { value: work() };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: error.message };
  }
}

const variants = [
  { endpoints: 2, threshold: 1, cooldown: 7 },
  { endpoints: 3, threshold: 2, cooldown: 50 },
  { endpoints: 4, threshold: 3, cooldown: 125 },
];

for (const variant of variants) {
  for (const seed of [0x23a5, 0xb917]) {
    test(`RPC failure-history model: ${variant.endpoints} endpoints, threshold ${variant.threshold}, seed ${seed}`, () => {
      const urls = Array.from(
        { length: variant.endpoints },
        (_, i) => `https://rpc-${i}.example`,
      );
      const configured = [...urls, urls[0]!];
      const manager = new RpcCircuitBreakerManager(configured, {
        failureThreshold: variant.threshold,
        cooldownPeriodMs: variant.cooldown,
      });
      const model = new FailureHistoryModel(
        urls,
        variant.threshold,
        variant.cooldown,
      );
      // 构造参数与返回快照均归调用方所有；只比较公开接口，不读取生产私有字段。
      configured.splice(0, configured.length, "https://later.example");
      let step = 0;
      const apply = (action: Action) => {
        const expected = outcome(() => model.apply(action));
        const actual = outcome(() => {
          if (action.kind === "failure")
            return manager.recordFailure(action.url, action.now);
          if (action.kind === "success")
            return manager.recordSuccess(action.url);
          if (action.kind === "select")
            return manager.getActiveEndpoint(action.now);
          const snapshot = manager.getStatus();
          for (const endpoint of snapshot) {
            endpoint.isHealthy = !endpoint.isHealthy;
            endpoint.failures = -999;
          }
          snapshot.reverse().push({
            url: "https://snapshot-only.example",
            isHealthy: true,
            failures: 0,
          });
        });
        expect({ step, action, actual, status: manager.getStatus() }).toEqual({
          step,
          action,
          actual: expected,
          status: model.status(),
        });
        step++;
      };
      apply({ kind: "select", now: 1000 });
      // 每条轨迹都强制覆盖旧观察不能缩短失败段、严格到期和逐端点惰性恢复。
      for (const url of urls) {
        for (let count = 0; count < variant.threshold; count++)
          apply({ kind: "failure", url, now: 1000 });
        apply({ kind: "failure", url, now: 900 });
      }
      apply({ kind: "select", now: 1000 + variant.cooldown });
      apply({ kind: "select", now: 1001 + variant.cooldown });
      apply({ kind: "success", url: urls[0]! });
      for (let count = 0; count < variant.threshold; count++)
        apply({ kind: "failure", url: urls[0]!, now: -500 });
      apply({ kind: "select", now: -500 + variant.cooldown });
      apply({ kind: "select", now: -499 + variant.cooldown });
      apply({ kind: "snapshot" });
      apply({ kind: "failure", url: "unknown", now: NaN });
      apply({ kind: "failure", url: urls[0]!, now: NaN });
      apply({ kind: "select", now: Infinity });

      let randomState = seed;
      const random = () => {
        randomState ^= randomState << 13;
        randomState ^= randomState >>> 17;
        randomState ^= randomState << 5;
        return randomState >>> 0;
      };
      const clocks = [
        -500,
        0,
        100,
        900,
        1000,
        1000 + variant.cooldown,
        1001 + variant.cooldown,
        2000,
        10000,
      ];
      for (let i = 0; i < 384; i++) {
        const choice = random() % 8;
        const url = [...urls, "unknown"][random() % (urls.length + 1)]!;
        const now = clocks[random() % clocks.length]!;
        if (choice < 3) apply({ kind: "failure", url, now });
        else if (choice === 3) apply({ kind: "success", url });
        else if (choice < 7) apply({ kind: "select", now });
        else apply({ kind: "snapshot" });
      }
      // 排空失败段后再启用同一实例，防止长轨迹偶然以不可用状态结束而漏掉复用。
      for (const url of urls) apply({ kind: "success", url });
      apply({ kind: "select", now: -1000 });
      for (const url of urls) {
        for (let count = 0; count < variant.threshold; count++)
          apply({ kind: "failure", url, now: 100 });
      }
      apply({ kind: "select", now: 100 + variant.cooldown });
      apply({ kind: "select", now: 101 + variant.cooldown });
    });
  }
}
