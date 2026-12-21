import { expect, test } from "bun:test";
import { loadConfig } from "../src/config.js";
import { proxy } from "../src/proxy.js";

const config = loadConfig({
  PAY_TO: "0x1234567890123456789012345678901234567890",
  UPSTREAM_URL: "https://upstream.example",
  UPSTREAM_TIMEOUT_MS: "1000",
  LOG_ENABLED: "false",
});
const abortBody = JSON.stringify({ error: "upstream_timeout_or_abort" });

async function handoff(method: string, response: Response) {
  const caller = new AbortController();
  let resolve!: (value: Response) => void;
  const ready = new Promise<Response>((done) => {
    resolve = done;
  });
  let calls = 0;
  let signal: AbortSignal | undefined;
  const pending = proxy(
    new Request("https://gateway.example/v1/echo", {
      method,
      signal: caller.signal,
    }),
    config,
    (request) => {
      calls++;
      signal = request.signal;
      return ready;
    },
  );
  // 同一轮先交付响应再取消，固定竞争顺序；不依赖计时器抢跑或真实网络。
  resolve(response);
  caller.abort(new Error("caller stopped waiting"));
  const result = await pending;
  expect(calls).toBe(1);
  expect(signal?.aborted).toBe(true);
  return { status: result.status, body: await result.text() };
}

test("GET bodyless response cannot hide cancellation during handoff", async () => {
  expect(await handoff("GET", new Response(null))).toEqual({
    status: 504,
    body: abortBody,
  });
});

test("HEAD bodyless response cannot hide cancellation during handoff", async () => {
  expect(await handoff("HEAD", new Response(null))).toEqual({
    status: 504,
    body: abortBody,
  });
});

test("null-body status responses retain the abort diagnostic for GET and HEAD", async () => {
  const actual = [];
  const expected = [];
  for (const method of ["GET", "HEAD"]) {
    for (const status of [204, 205, 304]) {
      actual.push({
        method,
        upstreamStatus: status,
        ...(await handoff(method, new Response(null, { status }))),
      });
      expected.push({
        method,
        upstreamStatus: status,
        status: 504,
        body: abortBody,
      });
    }
  }
  // 汇总全部状态后比较，避免首个失败掩盖其他无正文状态的覆盖。
  expect(actual).toEqual(expected);
});

test("live bodyless responses preserve status and ordinary headers", async () => {
  for (const method of ["GET", "HEAD"]) {
    for (const status of [200, 204, 205, 304]) {
      const response = await proxy(
        new Request("https://gateway.example/v1/echo", { method }),
        config,
        async () =>
          new Response(null, {
            status,
            headers: { "x-upstream-result": "kept" },
          }),
      );
      expect(response.status).toBe(status);
      expect(response.headers.get("x-upstream-result")).toBe("kept");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe("");
    }
  }
});

test("pre-aborted bodyless requests never admit the transport", async () => {
  for (const method of ["GET", "HEAD", "POST"]) {
    const caller = new AbortController();
    caller.abort();
    let calls = 0;
    const response = await proxy(
      new Request("https://gateway.example/v1/echo", {
        method,
        signal: caller.signal,
      }),
      config,
      async () => {
        calls++;
        return new Response(null);
      },
    );
    expect(calls).toBe(0);
    expect(response.status).toBe(504);
    expect(await response.text()).toBe(abortBody);
  }
});

test("cancelled handoff still cancels a non-null body and releases its lock", async () => {
  let cancelled = 0;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled++;
    },
  });
  expect(await handoff("GET", new Response(body))).toEqual({
    status: 504,
    body: abortBody,
  });
  expect(cancelled).toBe(1);
  expect(body.locked).toBe(false);
});
