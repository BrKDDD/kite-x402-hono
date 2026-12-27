import { expect, test } from "bun:test";
import { RpcCircuitBreakerManager } from "../src/rpc-circuit-breaker.js";

const message = "RPC endpoints must be an array of nonempty strings";

test("endpoint lists that are not arrays are rejected instead of coerced", () => {
  const inputs: unknown[] = [
    "https://rpc-a.example",
    "a",
    null,
    undefined,
    { length: 1, 0: "https://rpc-a.example" },
    new Set(["https://rpc-a.example"]),
  ];
  for (const input of inputs) {
    expect(() => new RpcCircuitBreakerManager(input as string[])).toThrow(
      message,
    );
  }
});

test("valid endpoint arrays keep their existing construction and selection", () => {
  const manager = new RpcCircuitBreakerManager([
    "https://rpc-a.example",
    "https://rpc-b.example",
  ]);
  expect(manager.getActiveEndpoint(1000)).toBe("https://rpc-a.example");
  expect(manager.getStatus()).toEqual([
    { url: "https://rpc-a.example", isHealthy: true, failures: 0 },
    { url: "https://rpc-b.example", isHealthy: true, failures: 0 },
  ]);
  expect(() => new RpcCircuitBreakerManager([])).toThrow(
    "At least one RPC URL is required",
  );
  expect(() => new RpcCircuitBreakerManager(["   "])).toThrow(
    "RPC endpoints must be nonempty strings",
  );
});
