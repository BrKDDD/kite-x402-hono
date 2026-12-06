import { expect, test } from "bun:test";
import { RpcCircuitBreakerManager } from "../src/rpc-circuit-breaker.js";

for (const invalid of [NaN, Infinity, -Infinity]) {
  test(`invalid failure clock ${invalid} cannot poison circuit recovery`, () => {
    const manager = new RpcCircuitBreakerManager(["rpc-a", "rpc-b"], {
      failureThreshold: 1,
      cooldownPeriodMs: 50,
    });
    expect(() => manager.recordFailure("rpc-a", invalid)).toThrow();
    expect(manager.getStatus()[0]).toEqual({
      url: "rpc-a",
      isHealthy: true,
      failures: 0,
    });
    manager.recordFailure("rpc-a", 1_000);
    expect(manager.getActiveEndpoint(1_000)).toBe("rpc-b");
    expect(manager.getActiveEndpoint(1_051)).toBe("rpc-a");
  });

  test(`invalid recovery clock ${invalid} cannot reset a failed circuit`, () => {
    const manager = new RpcCircuitBreakerManager(["rpc-a"], {
      failureThreshold: 1,
      cooldownPeriodMs: 50,
    });
    manager.recordFailure("rpc-a", 1_000);
    expect(() => manager.getActiveEndpoint(invalid)).toThrow(/clock/i);
    expect(manager.getStatus()[0]?.isHealthy).toBe(false);
    expect(manager.getActiveEndpoint(1_051)).toBe("rpc-a");
  });
}
