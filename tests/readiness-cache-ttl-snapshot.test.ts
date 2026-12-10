import { expect, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

test("readiness caching uses the TTL observed during validation", async () => {
  let reads = 0;
  const probe = new ReadinessProbe({
    get cacheTtlMs() {
      reads++;
      return reads === 1 ? 60_000 : 0;
    },
  });

  const fresh = await probe.check();
  expect(fresh.cached).toBe(false);
  expect(await probe.check()).toEqual({ ...fresh, cached: true });
  expect(reads).toBe(1);
});
