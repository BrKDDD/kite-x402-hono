import { expect, test } from "bun:test";
import type { FacilitatorClient } from "@x402/core/server";
import type { SupportedResponse } from "@x402/core/types";
import { createApp, KITE_NETWORKS, loadConfig } from "../src/index.js";

const capabilities: SupportedResponse = {
  kinds: Object.values(KITE_NETWORKS).map((chain) => ({
    x402Version: 2,
    scheme: "exact",
    network: chain.network,
  })),
  extensions: [],
  signers: {},
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

// 等待当前批次的微任务处理完；不以网络耗时或任意毫秒阈值判断是否合并查询。
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

function gateway(
  getSupported: FacilitatorClient["getSupported"],
  env: Record<string, string> = {},
) {
  const forbidden = { verify: 0, settle: 0, upstream: 0 };
  const app = createApp(
    loadConfig({
      PAY_TO: "0x0000000000000000000000000000000000000001",
      UPSTREAM_URL: "https://upstream.example",
      KITE_NETWORK: "testnet",
      LOG_ENABLED: "false",
      ...env,
    }),
    {
      facilitator: {
        getSupported,
        verify: async () => {
          forbidden.verify++;
          throw new Error("Readiness must not verify a payment");
        },
        settle: async () => {
          forbidden.settle++;
          throw new Error("Readiness must not settle a payment");
        },
      },
      fetchUpstream: async () => {
        forbidden.upstream++;
        throw new Error("Readiness must not call a paid upstream");
      },
    },
  );
  return { app, forbidden };
}

test("readyz_inflight_successful_burst_uses_one_capability_lookup", async () => {
  const gate = deferred<SupportedResponse>();
  const observed = deferred<void>();
  let calls = 0;
  const { app, forbidden } = gateway(() => {
    calls++;
    observed.resolve();
    return gate.promise;
  });
  const requests = Array.from({ length: 6 }, () => app.request("/readyz"));
  await observed.promise;
  await nextTurn();
  const callsBeforeCompletion = calls;
  gate.resolve(capabilities);
  const responses = await Promise.all(requests);
  expect(responses.map((response) => response.status)).toEqual(
    Array(6).fill(200),
  );
  const bodies = await Promise.all(
    responses.map((response) => response.json()),
  );
  expect(
    bodies.every((body) => body.ok && body.network === "eip155:2368"),
  ).toBe(true);
  expect(
    responses.every(
      (response) => response.headers.get("cache-control") === "no-store",
    ),
  ).toBe(true);
  expect(forbidden).toEqual({ verify: 0, settle: 0, upstream: 0 });
  expect(callsBeforeCompletion).toBe(1);
  expect(calls).toBe(1);
});

test("readyz_inflight_rejected_burst_shares_failure_then_rechecks", async () => {
  const gate = deferred<SupportedResponse>();
  const observed = deferred<void>();
  let calls = 0;
  let failing = true;
  const { app, forbidden } = gateway(() => {
    calls++;
    observed.resolve();
    return failing ? gate.promise : Promise.resolve(capabilities);
  });
  const requests = Array.from({ length: 6 }, () => app.request("/readyz"));
  await observed.promise;
  await nextTurn();
  const callsBeforeCompletion = calls;
  gate.reject(new Error("private-fixture-backend-message"));
  const responses = await Promise.all(requests);
  expect(responses.map((response) => response.status)).toEqual(
    Array(6).fill(503),
  );
  for (const response of responses) {
    expect(await response.json()).toEqual({
      ok: false,
      error: "facilitator_unavailable",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  failing = false;
  expect((await app.request("/readyz")).status).toBe(200);
  expect(forbidden).toEqual({ verify: 0, settle: 0, upstream: 0 });
  expect(callsBeforeCompletion).toBe(1);
  expect(calls).toBe(2);
});

test("readyz_inflight_sequential_requests_keep_fresh_shape_and_network_checks", async () => {
  const values: unknown[] = [
    null,
    capabilities,
    { ...capabilities, kinds: [] },
    { kinds: [null] },
    capabilities,
  ];
  let calls = 0;
  const { app, forbidden } = gateway(
    async () => values[calls++] as SupportedResponse,
  );
  const statuses: number[] = [];
  for (const _value of values)
    statuses.push((await app.request("/readyz")).status);
  expect(statuses).toEqual([503, 200, 503, 503, 200]);
  expect(calls).toBe(5);
  expect(forbidden).toEqual({ verify: 0, settle: 0, upstream: 0 });
});

test("readyz_inflight_liveness_and_maintenance_do_not_wait_for_the_facilitator", async () => {
  const gate = deferred<SupportedResponse>();
  const observed = deferred<void>();
  let calls = 0;
  const { app, forbidden } = gateway(() => {
    calls++;
    observed.resolve();
    return gate.promise;
  });
  const pending = app.request("/readyz");
  await observed.promise;
  let healthStatus: number | undefined;
  let liveStatus: number | undefined;
  const health = Promise.resolve(app.request("/healthz")).then((response) => {
    healthStatus = response.status;
  });
  const live = Promise.resolve(app.request("/livez")).then((response) => {
    liveStatus = response.status;
  });
  await nextTurn();
  const before = [healthStatus, liveStatus];
  gate.resolve(capabilities);
  await Promise.all([pending, health, live]);
  expect(before).toEqual([200, 200]);
  expect(calls).toBe(1);
  expect(forbidden).toEqual({ verify: 0, settle: 0, upstream: 0 });
  const maintenance = gateway(
    async () => {
      throw new Error("Maintenance must not query capabilities");
    },
    { MAINTENANCE_MODE: "true" },
  );
  const response = await maintenance.app.request("/readyz");
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    ok: false,
    error: "maintenance_mode",
  });
});

test("readyz_inflight_does_not_capture_payment_initialization_queries", async () => {
  const gate = deferred<SupportedResponse>();
  const observed = deferred<void>();
  let calls = 0;
  const { app, forbidden } = gateway(() => {
    calls++;
    if (calls === 1) {
      observed.resolve();
      return gate.promise;
    }
    return Promise.resolve(capabilities);
  });
  const pending = app.request("/readyz");
  await observed.promise;
  let paymentStatus: number | undefined;
  const unpaid = Promise.resolve(app.request("/v1/tool")).then((response) => {
    paymentStatus = response.status;
    return response;
  });
  await nextTurn();
  const before = paymentStatus;
  gate.resolve(capabilities);
  const [, challenge] = await Promise.all([pending, unpaid]);
  expect(before).toBe(402);
  expect(challenge.headers.has("payment-required")).toBe(true);
  expect(calls).toBeGreaterThan(1);
  expect(forbidden).toEqual({ verify: 0, settle: 0, upstream: 0 });
});

test("readyz_inflight_state_is_private_to_each_app_instance", async () => {
  const first = deferred<SupportedResponse>();
  const second = deferred<SupportedResponse>();
  let firstCalls = 0;
  let secondCalls = 0;
  const testnet = gateway(() => {
    firstCalls++;
    return first.promise;
  });
  const mainnet = gateway(
    () => {
      secondCalls++;
      return second.promise;
    },
    { KITE_NETWORK: "mainnet" },
  );
  const responses = [
    testnet.app.request("/readyz"),
    mainnet.app.request("/readyz"),
  ] as const;
  await nextTurn();
  const before = [firstCalls, secondCalls];
  first.resolve(capabilities);
  second.resolve(capabilities);
  const [left, right] = await Promise.all(responses);
  expect(before).toEqual([1, 1]);
  expect((await left.json()).network).toBe("eip155:2368");
  expect((await right.json()).network).toBe("eip155:2366");
});

test("readyz_inflight_synchronous_backend_failure_does_not_pin_the_next_check", async () => {
  let fail = true;
  let calls = 0;
  const { app, forbidden } = gateway(() => {
    calls++;
    if (fail) throw new Error("private-fixture-sync-error");
    return Promise.resolve(capabilities);
  });
  const failed = await app.request("/readyz");
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({
    ok: false,
    error: "facilitator_unavailable",
  });
  fail = false;
  expect((await app.request("/readyz")).status).toBe(200);
  expect(calls).toBe(2);
  expect(forbidden).toEqual({ verify: 0, settle: 0, upstream: 0 });
});

test("readyz_inflight_default_http_client_shares_a_real_loopback_query", async () => {
  const gate = deferred<void>();
  const observed = deferred<void>();
  const requests: { method: string; path: string }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      requests.push({ method: request.method, path });
      if (request.method !== "GET" || path !== "/v2/supported")
        return new Response(null, { status: 404 });
      observed.resolve();
      await gate.promise;
      return Response.json(capabilities);
    },
  });
  try {
    // 真实默认HTTP客户端只访问本次临时facilitator；不注入或请求任何真实付款。
    const app = createApp(
      loadConfig({
        PAY_TO: "0x0000000000000000000000000000000000000001",
        UPSTREAM_URL: "https://upstream.example",
        FACILITATOR_URL: `http://127.0.0.1:${server.port}/v2`,
        KITE_NETWORK: "testnet",
        LOG_ENABLED: "false",
      }),
      {
        fetchUpstream: async () => {
          throw new Error("Readiness must not call upstream");
        },
      },
    );
    const pending = Array.from({ length: 6 }, () => app.request("/readyz"));
    await observed.promise;
    gate.resolve();
    const responses = await Promise.all(pending);
    expect(responses.map((response) => response.status)).toEqual(
      Array(6).fill(200),
    );
    expect(requests).toEqual([{ method: "GET", path: "/v2/supported" }]);
  } finally {
    gate.resolve();
    server.stop(true);
  }
});
