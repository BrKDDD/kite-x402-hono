import { expect, test } from "bun:test";
import { IdempotencyCache } from "../src/idempotency.js";

const body = (n: number) => new Uint8Array(n);
const headers = new Headers({ "content-type": "application/json" });

test("complete reclaims expired peer records before enforcing maxBytes", () => {
  const cache = new IdempotencyCache({ maxBytes: 100 });

  cache.acquire("a", 100, 1000);
  cache.complete("a", 200, headers, body(60), 100, 1000);
  expect(cache.bytes()).toBe(60);

  // Acquire while "a" is still live, then settle after "a" expires at t=1100.
  expect(cache.acquire("b", 100, 1050).status).toBe("acquired");
  cache.complete("b", 200, headers, body(60), 100, 1110);

  expect(cache.bytes()).toBe(60);
  expect(cache.size()).toBe(1);
  expect(cache.acquire("b", 100, 1110).status).toBe("cached");
});

test("complete still rejects completions that exceed maxBytes when peers remain live", () => {
  const cache = new IdempotencyCache({ maxBytes: 100 });

  cache.acquire("a", 100, 1000);
  cache.complete("a", 200, headers, body(60), 100, 1000);

  expect(cache.acquire("b", 100, 1050).status).toBe("acquired");
  cache.complete("b", 200, headers, body(60), 100, 1090);

  expect(cache.bytes()).toBe(60);
  expect(cache.size()).toBe(1);
  expect(cache.acquire("a", 100, 1090).status).toBe("cached");
  expect(cache.acquire("b", 100, 1090).status).toBe("acquired");
});
