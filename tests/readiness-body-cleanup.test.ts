import { expect, test } from "bun:test";
import { ReadinessProbe } from "../src/readiness-probe.js";

function response(status: number, cancel: () => unknown): Response {
  return Object.defineProperty(new Response(null, { status }), "body", {
    value: { cancel },
  });
}

async function check(responses: Response[], expected: number) {
  const original = globalThis.fetch;
  const methods: string[] = [];
  globalThis.fetch = Object.assign(
    async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      methods.push(init?.method ?? "GET");
      return responses[methods.length - 1]!;
    },
    { preconnect: original.preconnect },
  );
  try {
    const probe = new ReadinessProbe().addTarget({
      name: "upstream",
      url: "https://upstream.example",
    });
    const fresh = await probe.check();
    expect(methods).toEqual(
      responses.length === 1 ? ["HEAD"] : ["HEAD", "GET"],
    );
    expect(fresh.status).toBe(expected < 500 ? "UP" : "DOWN");
    expect(fresh.targets.upstream).toMatchObject({
      healthy: expected < 500,
      statusCode: expected,
    });
    expect(fresh.targets.upstream?.error).toBeUndefined();
    expect(await probe.check()).toEqual({ ...fresh, cached: true });
    expect(methods).toHaveLength(responses.length);
  } finally {
    globalThis.fetch = original;
  }
}

test("a throwing body getter leaves a successful readiness HEAD intact", async () => {
  const head = Object.defineProperty(
    new Response(null, { status: 200 }),
    "body",
    {
      get() {
        throw new Error("body unavailable");
      },
    },
  );
  await check([head], 200);
});

test("synchronous cleanup errors cannot skip the readiness GET fallback", async () => {
  const cancelled: string[] = [];
  const head = response(405, () => {
    cancelled.push("HEAD");
    throw new Error("cleanup failed");
  });
  const get = response(402, () => {
    cancelled.push("GET");
  });
  await check([head, get], 402);
  expect(cancelled).toEqual(["HEAD", "GET"]);
});

test("a failed GET cleanup preserves its HTTP failure status", async () => {
  const head = response(501, () => Promise.reject(new Error("cleanup failed")));
  const get = response(503, () => {
    throw new Error("cleanup failed");
  });
  await check([head, get], 503);
});
