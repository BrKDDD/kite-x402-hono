import { expect, spyOn, test } from "bun:test";
import { RpcCircuitBreakerManager } from "../src/index.js";

const A = "https://rpc-a.example";
const B = "https://rpc-b.example";

// 只观察公开状态和端点选择；URL只是内存标识，不执行RPC或付款。
function selected(manager: RpcCircuitBreakerManager, now?: number): string {
  try {
    return manager.getActiveEndpoint(now);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error.message;
  }
}

test("RPC cooldown retains latest failure time after an already open circuit rewinds", () => {
  const manager = new RpcCircuitBreakerManager([A, B], {
    failureThreshold: 1,
    cooldownPeriodMs: 50,
  });
  manager.recordFailure(A, 1000);
  manager.recordFailure(A, 800);
  // 后到的较早时间不能缩短同一失败段的冷却，也不能清掉真实失败数。
  const endpoint = selected(manager, 1000);
  expect({ endpoint, state: manager.getStatus()[0] }).toEqual({
    endpoint: B,
    state: { url: A, isHealthy: false, failures: 2 },
  });
  expect(selected(manager, 1050)).toBe(B);
  expect(selected(manager, 1051)).toBe(A);
});

test("RPC cooldown retains earlier observations before the failure threshold trips", () => {
  const manager = new RpcCircuitBreakerManager([A, B], {
    failureThreshold: 3,
    cooldownPeriodMs: 50,
  });
  manager.recordFailure(A, 1000);
  manager.recordFailure(A, 900);
  manager.recordFailure(A, 800);
  const endpoint = selected(manager, 1000);
  expect({ endpoint, state: manager.getStatus()[0] }).toEqual({
    endpoint: B,
    state: { url: A, isHealthy: false, failures: 3 },
  });
  expect(selected(manager, 1050)).toBe(B);
  expect(selected(manager, 1051)).toBe(A);
});

test("RPC cooldown preserves default clock failure streak across wall clock rollback", () => {
  let now = 2000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const manager = new RpcCircuitBreakerManager([A], {
      failureThreshold: 1,
      cooldownPeriodMs: 50,
    });
    manager.recordFailure(A);
    now = 1000;
    manager.recordFailure(A);
    now = 2000;
    expect(selected(manager)).toBe("All RPC circuits are open");
    now = 2050;
    expect(selected(manager)).toBe("All RPC circuits are open");
    now = 2051;
    expect(selected(manager)).toBe(A);
  } finally {
    clock.mockRestore();
  }
});

test("RPC cooldown keeps strict boundary and forward failure extension", () => {
  const manager = new RpcCircuitBreakerManager([A, A, B], {
    failureThreshold: 1,
    cooldownPeriodMs: 50,
  });
  manager.recordFailure(A, 1000);
  manager.recordFailure(A, 1040);
  expect(selected(manager, 1090)).toBe(B);
  expect(selected(manager, 1091)).toBe(A);
  expect(manager.getStatus()).toEqual([
    { url: A, isHealthy: true, failures: 0 },
    { url: B, isHealthy: true, failures: 0 },
  ]);
});

test("RPC cooldown starts a new timestamp epoch after explicit success and recovery", () => {
  const manager = new RpcCircuitBreakerManager([A], {
    failureThreshold: 1,
    cooldownPeriodMs: 50,
  });
  manager.recordFailure(A, 1000);
  manager.recordSuccess(A);
  // 成功结束旧失败段；不把旧高水位无限延续到后续独立失败段。
  manager.recordFailure(A, 10);
  expect(selected(manager, 60)).toBe("All RPC circuits are open");
  expect(selected(manager, 61)).toBe(A);
  // 自动冷却恢复同样清零失败段，保留现有有限负时间的可测试输入契约。
  manager.recordFailure(A, -500);
  expect(selected(manager, -450)).toBe("All RPC circuits are open");
  expect(selected(manager, -449)).toBe(A);
});

test("RPC cooldown isolates endpoints and retains clock rejection and status snapshots", () => {
  const manager = new RpcCircuitBreakerManager([A, B], {
    failureThreshold: 1,
    cooldownPeriodMs: 50,
  });
  manager.recordFailure(A, 1000);
  manager.recordFailure(B, 100);
  expect(selected(manager, 150)).toBe("All RPC circuits are open");
  expect(selected(manager, 151)).toBe(B);
  expect(manager.getStatus()[0]).toEqual({
    url: A,
    isHealthy: false,
    failures: 1,
  });
  const snapshot = manager.getStatus();
  snapshot[0]!.isHealthy = true;
  for (const invalid of [NaN, Infinity, -Infinity]) {
    expect(() => manager.recordFailure(A, invalid)).toThrow(/clock/);
    expect(() => manager.getActiveEndpoint(invalid)).toThrow(/clock/);
    expect(() => manager.recordFailure("unknown", invalid)).not.toThrow();
  }
  expect(manager.getStatus()[0]?.isHealthy).toBe(false);
  expect(selected(manager, 1051)).toBe(A);
});
