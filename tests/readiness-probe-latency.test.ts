import { expect, spyOn, test } from "bun:test";
import { ReadinessProbe } from "../src/index.js";

type Handler = (
  url: string,
  init?: RequestInit,
) => Response | Promise<Response>;

async function clocks(
  exercise: (control: {
    set: (wall: number, elapsed: number) => void;
    respond: (handler: Handler) => void;
    calls: string[];
  }) => Promise<void>,
) {
  let wall = 1000;
  let elapsed = 100;
  let handler: Handler = () => {
    throw new Error("Unexpected fixture fetch");
  };
  const calls: string[] = [];
  const wallClock = spyOn(Date, "now").mockImplementation(() => wall);
  const elapsedClock = spyOn(performance, "now").mockImplementation(
    () => elapsed,
  );
  const originalFetch = globalThis.fetch;
  // 所有传输都是内存替身；不调用原fetch，也不联系钱包、签名器或公共RPC。
  globalThis.fetch = ((
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = String(input);
    expect(new URL(url).hostname.endsWith(".example")).toBe(true);
    expect(init?.redirect).toBe("error");
    calls.push(init?.method ?? "GET");
    return Promise.resolve(handler(url, init));
  }) as unknown as typeof fetch;
  try {
    await exercise({
      set: (nextWall, nextElapsed) => {
        wall = nextWall;
        elapsed = nextElapsed;
      },
      respond: (nextHandler) => {
        handler = nextHandler;
      },
      calls,
    });
  } finally {
    globalThis.fetch = originalFetch;
    elapsedClock.mockRestore();
    wallClock.mockRestore();
  }
}

const probe = () =>
  new ReadinessProbe().addTarget({
    name: "target",
    url: "https://probe.example",
  });

test("readiness elapsed latency survives a backward wall clock on HEAD success", async () => {
  await clocks(async ({ set, respond, calls }) => {
    respond(() => {
      set(-29000, 112.5);
      return new Response(null, { status: 200 });
    });
    const snapshot = await probe().check();
    expect(snapshot.timestamp).toBe(1000);
    expect(snapshot.status).toBe("UP");
    expect(snapshot.targets.target).toMatchObject({
      healthy: true,
      statusCode: 200,
      latencyMs: 12.5,
    });
    expect(calls).toEqual(["HEAD"]);
  });
});

test("readiness elapsed latency ignores a forward wall clock on HTTP failure", async () => {
  await clocks(async ({ set, respond }) => {
    respond(() => {
      set(301000, 120.25);
      return new Response(null, { status: 503 });
    });
    const snapshot = await probe().check();
    expect(snapshot.timestamp).toBe(1000);
    expect(snapshot.status).toBe("DOWN");
    expect(snapshot.targets.target).toMatchObject({
      healthy: false,
      statusCode: 503,
      latencyMs: 20.25,
    });
  });
});

test("readiness elapsed latency includes HEAD and GET fallback across clock steps", async () => {
  await clocks(async ({ set, respond, calls }) => {
    respond((_url, init) => {
      if (init?.method === "HEAD") {
        set(900, 105);
        return new Response(null, { status: 405 });
      }
      set(800, 115.5);
      return new Response(null, { status: 200 });
    });
    const snapshot = await probe().check();
    expect(snapshot.status).toBe("UP");
    expect(snapshot.targets.target).toMatchObject({
      statusCode: 200,
      latencyMs: 15.5,
    });
    expect(calls).toEqual(["HEAD", "GET"]);
  });
});

test("readiness elapsed latency measures rejected transport with a rewinding wall clock", async () => {
  await clocks(async ({ set, respond }) => {
    respond(() => {
      set(0, 107.25);
      throw new Error("Synthetic transport failure");
    });
    const snapshot = await probe().check();
    expect(snapshot.status).toBe("DOWN");
    expect(snapshot.targets.target).toMatchObject({
      healthy: false,
      error: "Synthetic transport failure",
      latencyMs: 7.25,
    });
    expect(snapshot.targets.target?.statusCode).toBeUndefined();
  });
});

test("readiness elapsed latency keeps ordinary transport health and wall timestamps", async () => {
  await clocks(async ({ set, respond }) => {
    respond(() => {
      set(1010, 110);
      return new Response(null, { status: 402 });
    });
    const snapshot = await probe().check();
    expect(snapshot.timestamp).toBe(1000);
    expect(snapshot.targets.target).toMatchObject({
      healthy: true,
      statusCode: 402,
      latencyMs: 10,
    });
    // 402只证明传输可达，不升级为支付已验证、上游可用或链上结算的证据。
    expect(snapshot.status).toBe("UP");
  });
});

test("readiness elapsed latency keeps per target timing aggregation and isolated cache snapshots", async () => {
  await clocks(async ({ set, respond, calls }) => {
    respond((url) => {
      if (url.includes("one.example")) {
        set(1010, 110);
        return new Response(null, { status: 200 });
      }
      set(1020, 120);
      return new Response(null, { status: 503 });
    });
    const instance = new ReadinessProbe({ cacheTtlMs: 5000 })
      .addTarget({ name: "one", url: "https://one.example" })
      .addTarget({ name: "two", url: "https://two.example" });
    const snapshot = await instance.check();
    expect(snapshot.status).toBe("DEGRADED");
    expect(snapshot.targets.one?.latencyMs).toBe(20);
    expect(snapshot.targets.two?.latencyMs).toBe(10);
    expect(snapshot.timestamp).toBe(1000);
    snapshot.targets.one!.latencyMs = 999;
    set(999999, 121);
    const cached = await instance.check();
    expect(cached.cached).toBe(true);
    expect(cached.timestamp).toBe(1000);
    expect(cached.targets.one?.latencyMs).toBe(20);
    expect(cached.targets.two?.latencyMs).toBe(10);
    expect(calls).toEqual(["HEAD", "HEAD"]);
  });
});
