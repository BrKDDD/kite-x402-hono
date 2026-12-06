import { expect, test } from "bun:test";
import { proxy, type FetchUpstream } from "../src/proxy.js";
import { harness, signature, testConfig } from "./helpers.js";

const config = testConfig({ UPSTREAM_TIMEOUT_MS: "25" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function tick() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function bounded<T>(promise: Promise<T>, label: string, ms = 1000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} hung`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

test("proxy times out when an injected upstream ignores the abort signal", async () => {
  const admitted = deferred<void>();
  const late = deferred<Response>();
  let upstreamSignal: AbortSignal | undefined;
  const eventuallyReleased = late.promise;

  const response = await bounded(
    proxy(
      new Request("https://gateway.example/v1/echo"),
      config,
      (request) => {
        upstreamSignal = request.signal;
        admitted.resolve();
        return eventuallyReleased;
      },
    ),
    "proxy with uncooperative upstream",
  );

  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({
    error: "upstream_timeout_or_abort",
  });
  expect(upstreamSignal?.aborted).toBe(true);

  late.resolve(new Response("late success"));
  await tick();
});

test("caller abort bounds a proxy call whose upstream ignores the signal", async () => {
  const controller = new AbortController();
  const admitted = deferred<void>();
  const late = deferred<Response>();
  let upstreamSignal: AbortSignal | undefined;

  const pending = proxy(
    new Request("https://gateway.example/v1/echo", {
      signal: controller.signal,
    }),
    config,
    (request) => {
      upstreamSignal = request.signal;
      admitted.resolve();
      return late.promise;
    },
  );

  await bounded(admitted.promise, "upstream admission");
  controller.abort();

  const response = await bounded(pending, "aborted proxy call");
  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({
    error: "upstream_timeout_or_abort",
  });
  expect(upstreamSignal?.aborted).toBe(true);

  late.resolve(new Response("late success"));
  await tick();
});

test("already-aborted request never calls the upstream transport", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;

  const response = await proxy(
    new Request("https://gateway.example/v1/echo", {
      signal: controller.signal,
    }),
    config,
    () => {
      calls++;
      return Promise.resolve(new Response("must not be used"));
    },
  );

  expect(calls).toBe(0);
  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({
    error: "upstream_timeout_or_abort",
  });
});

test("late upstream rejection after timeout does not change the returned response", async () => {
  const late = deferred<Response>();
  const response = await bounded(
    proxy(
      new Request("https://gateway.example/v1/echo"),
      config,
      () => late.promise,
    ),
    "proxy before late rejection",
  );

  expect(response.status).toBe(504);
  late.reject(new Error("late backend failure"));
  await tick();

  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({
    error: "upstream_timeout_or_abort",
  });
});

test("late upstream response after timeout is cancelled", async () => {
  const late = deferred<Response>();
  let cancellations = 0;
  const lateBody = new ReadableStream<Uint8Array>({
    cancel() {
      cancellations++;
    },
  });

  const response = await bounded(
    proxy(
      new Request("https://gateway.example/v1/echo"),
      config,
      () => late.promise,
    ),
    "proxy before late response",
  );

  expect(response.status).toBe(504);
  expect(cancellations).toBe(0);
  late.resolve(new Response(lateBody, { status: 200 }));
  await tick();

  expect(cancellations).toBe(1);
});

test("upstream body reads keep the existing deadline after headers arrive", async () => {
  let cancellations = 0;
  const stalledBody = new ReadableStream<Uint8Array>({
    start() {
      /* never enqueue, never close */
    },
    cancel() {
      cancellations++;
    },
  });

  const response = await bounded(
    proxy(
      new Request("https://gateway.example/v1/echo"),
      config,
      () => Promise.resolve(new Response(stalledBody, { status: 200 })),
    ),
    "proxy with stalled response body",
  );

  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({
    error: "upstream_timeout_or_abort",
  });
  expect(cancellations).toBeGreaterThan(0);
});

test("successful upstream responses keep status headers and body", async () => {
  const response = await proxy(
    new Request("https://gateway.example/v1/echo"),
    config,
    () =>
      Promise.resolve(
        new Response("protected body", {
          status: 202,
          headers: {
            "x-upstream": "kept",
            "content-encoding": "gzip",
          },
        }),
      ),
  );

  expect(response.status).toBe(202);
  expect(response.headers.get("x-upstream")).toBe("kept");
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("protected body");
});

test("a transport that returns a Response directly keeps its previous runtime behaviour", async () => {
  const directTransport = ((_request: Request) =>
    new Response("direct body")) as unknown as FetchUpstream;

  const response = await proxy(
    new Request("https://gateway.example/v1/echo"),
    config,
    directTransport,
  );

  expect(response.status).toBe(200);
  expect(await response.text()).toBe("direct body");
});

test("createApp paid path is bounded when the upstream transport ignores abort", async () => {
  const late = deferred<Response>();
  const { app, events } = harness({
    env: { UPSTREAM_TIMEOUT_MS: "25" },
    upstream: () => late.promise,
  });
  const paymentSignature = await signature(app);

  const response = await bounded(
    Promise.resolve(
      app.request("/v1/echo", {
        headers: { "payment-signature": paymentSignature },
      }),
    ),
    "createApp paid path",
  );

  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({
    error: "upstream_timeout_or_abort",
  });
  expect(events).toEqual(["verify", "upstream"]);

  late.resolve(new Response("late success"));
  await tick();
});
