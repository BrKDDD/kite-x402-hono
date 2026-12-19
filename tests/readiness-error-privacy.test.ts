import { afterEach, expect, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
const target = { name: "local", url: "http://127.0.0.1:1/health" };
function failWith(value: unknown) {
  globalThis.fetch = (() => Promise.reject(value)) as unknown as typeof fetch;
}
test("failed transport reports do not copy error messages or credentials", async () => {
  const marker = "DIAGNOSTIC_PRIVATE_VALUE";
  failWith(
    new Error(`request http://user:${marker}@127.0.0.1?session=${marker}`),
  );
  const report = await new ReadinessProbe().addTarget(target).check();
  expect(report.status).toBe("DOWN");
  expect(report.targets.local).toMatchObject({
    name: "local",
    healthy: false,
    error: "Probe request failed",
  });
  expect(JSON.stringify(report)).not.toContain(marker);
});
test("a thrown object is never stringified while creating failed evidence", async () => {
  let conversions = 0;
  failWith({
    toString() {
      conversions++;
      throw new Error("unexpected conversion");
    },
  });
  const report = await new ReadinessProbe().addTarget(target).check();
  expect(report.targets.local?.error).toBe("Probe request failed");
  expect(report.status).toBe("DOWN");
  expect(conversions).toBe(0);
});
test("a throwing Error message getter cannot reject the whole readiness check", async () => {
  const failure = new Error();
  let reads = 0;
  Object.defineProperty(failure, "message", {
    get() {
      reads++;
      throw new Error("unexpected message read");
    },
  });
  failWith(failure);
  const report = await new ReadinessProbe().addTarget(target).check();
  expect(report.status).toBe("DOWN");
  expect(report.targets.local?.error).toBe("Probe request failed");
  expect(reads).toBe(0);
});
test("cached and returned snapshots retain only fixed failed diagnostics", async () => {
  let calls = 0;
  globalThis.fetch = (() => {
    calls++;
    return Promise.reject("DIAGNOSTIC_PRIVATE_CACHE");
  }) as unknown as typeof fetch;
  const probe = new ReadinessProbe().addTarget(target);
  const first = await probe.check();
  expect(first.targets.local?.error).toBe("Probe request failed");
  first.targets.local!.error = "caller mutation";
  const second = await probe.check();
  expect(second.cached).toBe(true);
  expect(second.targets.local?.error).toBe("Probe request failed");
  expect(calls).toBe(1);
  expect(JSON.stringify(second)).not.toContain("DIAGNOSTIC_PRIVATE_CACHE");
});
test("HEAD fallback still cancels both bodies and records responsive success", async () => {
  const methods: string[] = [];
  let cancellations = 0;
  globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
    methods.push(String(init?.method));
    return Promise.resolve(
      new Response(
        new ReadableStream({
          cancel() {
            cancellations++;
          },
        }),
        { status: methods.length === 1 ? 405 : 200 },
      ),
    );
  }) as unknown as typeof fetch;
  const report = await new ReadinessProbe().addTarget(target).check();
  expect(report.status).toBe("UP");
  expect(methods).toEqual(["HEAD", "GET"]);
  expect(cancellations).toBe(2);
  expect(report.targets.local).toMatchObject({
    name: "local",
    healthy: true,
    statusCode: 200,
  });
  expect(report.targets.local?.error).toBeUndefined();
  expect(report.targets.local!.latencyMs).toBeGreaterThanOrEqual(0);
});
test("HTTP failure status remains separate from a rejected transport", async () => {
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(null, { status: 503 }),
    )) as unknown as typeof fetch;
  const report = await new ReadinessProbe().addTarget(target).check();
  expect(report.status).toBe("DOWN");
  expect(report.targets.local).toMatchObject({
    healthy: false,
    statusCode: 503,
  });
  expect(report.targets.local?.error).toBeUndefined();
});
