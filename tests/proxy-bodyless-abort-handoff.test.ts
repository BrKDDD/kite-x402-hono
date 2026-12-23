import { expect, test } from "bun:test";
import { proxy } from "../src/proxy.js";
import { testConfig } from "./helpers.js";

const config = testConfig({ UPSTREAM_TIMEOUT_MS: "1000" });
const bodylessCases = [
  { method: "GET", status: 200 },
  { method: "HEAD", status: 200 },
  { method: "GET", status: 204 },
  { method: "HEAD", status: 204 },
  { method: "GET", status: 205 },
  { method: "HEAD", status: 205 },
  { method: "GET", status: 304 },
  { method: "HEAD", status: 304 },
] as const;

function abortAfterMicrotasks(caller: AbortController, depth: number): void {
  let run = () => caller.abort();
  for (let i = 0; i < depth; i++) {
    const next = run;
    run = () => queueMicrotask(next);
  }
  run();
}

test("caller abort in the same turn as a bodyless upstream response returns 504", async () => {
  for (const { method, status } of bodylessCases) {
    const caller = new AbortController();
    let calls = 0;
    const response = await proxy(
      new Request("https://gateway.example/v1/echo", {
        method,
        signal: caller.signal,
      }),
      config,
      () => {
        calls++;
        caller.abort();
        return Promise.resolve(new Response(null, { status }));
      },
    );

    expect(calls).toBe(1);
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({
      error: "upstream_timeout_or_abort",
    });
  }
});

test("caller abort during the bodyless response handoff still returns 504", async () => {
  for (const { method, status } of bodylessCases) {
    const caller = new AbortController();
    let calls = 0;
    const response = await proxy(
      new Request("https://gateway.example/v1/echo", {
        method,
        signal: caller.signal,
      }),
      config,
      () => {
        calls++;
        abortAfterMicrotasks(caller, 4);
        return Promise.resolve(new Response(null, { status }));
      },
    );

    expect(calls).toBe(1);
    expect(caller.signal.aborted).toBe(true);
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({
      error: "upstream_timeout_or_abort",
    });
  }
});

test("live bodyless upstream responses keep their status when the caller stays active", async () => {
  for (const { method, status } of bodylessCases) {
    let calls = 0;
    const response = await proxy(
      new Request("https://gateway.example/v1/echo", { method }),
      config,
      () => {
        calls++;
        return Promise.resolve(new Response(null, { status }));
      },
    );

    expect(calls).toBe(1);
    expect(response.status).toBe(status);
    if (method === "HEAD" || [204, 205, 304].includes(status)) {
      expect(response.body).toBeNull();
    } else {
      expect(response.body).not.toBeNull();
    }
    expect(await response.text()).toBe("");
  }
});

test("same-turn abort still cancels a non-null response body before returning 504", async () => {
  const caller = new AbortController();
  let cancellations = 0;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      cancellations++;
    },
  });
  const response = await proxy(
    new Request("https://gateway.example/v1/echo", {
      signal: caller.signal,
    }),
    config,
    () => {
      caller.abort();
      return Promise.resolve(new Response(body, { status: 200 }));
    },
  );

  expect(response.status).toBe(504);
  expect(await response.json()).toEqual({
    error: "upstream_timeout_or_abort",
  });
  expect(cancellations).toBe(1);
});

test("redirect refusal keeps priority over an observed same-turn abort", async () => {
  const caller = new AbortController();
  const response = await proxy(
    new Request("https://gateway.example/v1/echo", {
      signal: caller.signal,
    }),
    config,
    () => {
      caller.abort();
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: "https://redirect.example" },
        }),
      );
    },
  );

  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: "upstream_redirect_refused" });
});

test("pre-aborted GET HEAD and POST requests never reach the upstream transport", async () => {
  for (const { method, status } of [
    { method: "GET", status: 504 },
    { method: "HEAD", status: 504 },
    { method: "POST", status: 408 },
  ] as const) {
    const caller = new AbortController();
    caller.abort();
    let calls = 0;
    const response = await proxy(
      new Request("https://gateway.example/v1/echo", {
        method,
        ...(method === "POST" ? { body: "payload" } : {}),
        signal: caller.signal,
      }),
      config,
      () => {
        calls++;
        return Promise.resolve(new Response("must not be used"));
      },
    );

    expect(calls).toBe(0);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      error:
        status === 504
          ? "upstream_timeout_or_abort"
          : "request_timeout_or_abort",
    });
  }
});
