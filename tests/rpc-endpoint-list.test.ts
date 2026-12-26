import { expect, test } from "bun:test";
import { RpcCircuitBreakerManager } from "../src/rpc-circuit-breaker.js";

test.each(["", "   ", undefined, 42])(
  "a non-endpoint entry %j cannot displace a configured RPC endpoint",
  (value) => {
    const endpoints = [value, "https://rpc.example"] as string[];
    expect(() => new RpcCircuitBreakerManager(endpoints)).toThrow(
      "RPC endpoints must be nonempty strings",
    );
  },
);

test("the circuit keeps the order of distinct configured endpoints", () => {
  const endpoints = new RpcCircuitBreakerManager(
    ["https://rpc-a.example", "https://rpc-a.example", "https://rpc-b.example"],
    { failureThreshold: 1 },
  );
  expect(endpoints.getActiveEndpoint(1000)).toBe("https://rpc-a.example");
  endpoints.recordFailure("https://rpc-a.example", 1000);
  expect(endpoints.getActiveEndpoint(1001)).toBe("https://rpc-b.example");
});
