import { expect, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

const overflow = [2_147_483_648, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE];

test("rejects overflowing default timeouts before any target is admitted", () => {
  for (const timeoutMs of overflow) {
    expect(() => new ReadinessProbe({ timeoutMs })).toThrow(
      "Invalid probe limits",
    );
  }
});

test("rejected target timeouts preserve the installed targets and warm cache", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      calls++;
      return new Response("ok");
    },
  });
  try {
    const probe = new ReadinessProbe({ cacheTtlMs: 60_000 });
    probe.addTarget({ name: "healthy", url: server.url.href });
    const original = await probe.check();
    for (const timeoutMs of overflow) {
      expect(() =>
        probe.addTarget({
          name: "rejected",
          url: server.url.href,
          timeoutMs,
        }),
      ).toThrow("Invalid target timeout");
      const cached = await probe.check();
      expect(cached).toEqual({ ...original, cached: true });
      expect(calls).toBe(1);
    }
  } finally {
    await server.stop(true);
  }
});

test("rejected target timeouts cannot split an active probe batch", async () => {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (entered = resolve));
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch() {
      calls++;
      entered();
      await waiting;
      return new Response("ok");
    },
  });
  const probe = new ReadinessProbe({ timeoutMs: 1000 });
  probe.addTarget({ name: "active", url: server.url.href });
  const first = probe.check();
  try {
    await started;
    expect(() =>
      probe.addTarget({
        name: "rejected",
        url: server.url.href,
        timeoutMs: 2_147_483_648,
      }),
    ).toThrow("Invalid target timeout");
    const second = probe.check();
    release();
    expect(await second).toEqual(await first);
    expect(calls).toBe(1);
    expect(Object.keys((await probe.check()).targets)).toEqual(["active"]);
  } finally {
    // 原版断言失败时也释放服务器和首个调用，避免把夹具悬挂误计为产品失败。
    release();
    await first;
    await server.stop(true);
  }
});

test("accepts the largest timer delay for defaults and explicit target overrides", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      calls++;
      return new Response("ok");
    },
  });
  try {
    // 最大延迟只作为截止时间；正常响应完成后须清理它，不实际等待该时长。
    for (const targetOverride of [false, true]) {
      const probe = new ReadinessProbe({
        timeoutMs: targetOverride ? 500 : 2_147_483_647,
      });
      probe.addTarget({
        name: "max-delay",
        url: server.url.href,
        ...(targetOverride ? { timeoutMs: 2_147_483_647 } : {}),
      });
      const result = await probe.check();
      expect(result.status).toBe("UP");
      expect(result.targets["max-delay"]?.statusCode).toBe(200);
    }
    expect(calls).toBe(2);
  } finally {
    await server.stop(true);
  }
});

test("keeps fractional delays, defaults and untimed cache TTL compatibility", () => {
  // 缓存TTL使用时间差比较，不传给setTimeout；此次上界不应误伤它。
  const probe = new ReadinessProbe({
    cacheTtlMs: Number.MAX_VALUE,
    timeoutMs: 500.5,
  });
  expect(
    probe.addTarget({
      name: "fractional",
      url: "http://127.0.0.1:1",
      timeoutMs: 1.5,
    }),
  ).toBe(probe);
  expect(new ReadinessProbe()).toBeInstanceOf(ReadinessProbe);
});

test("retains HEAD fallback and connectivity classification for valid timeouts", async () => {
  const methods: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      methods.push(request.method);
      return new Response(null, {
        status: request.method === "HEAD" ? 405 : 402,
      });
    },
  });
  try {
    const probe = new ReadinessProbe({ timeoutMs: 500 });
    probe.addTarget({ name: "paid-upstream", url: server.url.href });
    const result = await probe.check();
    expect(result.status).toBe("UP");
    expect(result.targets["paid-upstream"]?.statusCode).toBe(402);
    expect(methods).toEqual(["HEAD", "GET"]);
  } finally {
    await server.stop(true);
  }
});
