import { expect, test } from "bun:test";
import { proxy } from "../src/proxy.js";
import { harness, signature, testConfig } from "./helpers.js";

const config = testConfig({ UPSTREAM_TIMEOUT_MS: "1000" });

test("HEAD preserves a valid upstream Content-Length without a body", async () => {
  const response = await proxy(
    new Request("https://gateway.example/v1/echo", { method: "HEAD" }),
    config,
    async () =>
      new Response(null, {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-length": "123",
          etag: '"representation-1"',
        },
      }),
  );

  expect(response.status).toBe(200);
  expect(response.body).toBeNull();
  expect(response.headers.get("content-length")).toBe("123");
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("etag")).toBe('"representation-1"');
});

test.each([
  ["HEAD", 304],
  ["HEAD", 200],
])(
  "%s %s preserves valid Content-Length for the representation",
  async (method, status) => {
    const response = await proxy(
      new Request("https://gateway.example/v1/echo", { method }),
      config,
      async () =>
        new Response(null, {
          status,
          headers: { "content-length": "0", etag: '"empty"' },
        }),
    );

    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
    expect(response.headers.get("content-length")).toBe("0");
  },
);

test.each([204, 205])(
  "HEAD %s never forwards Content-Length",
  async (status) => {
    const response = await proxy(
      new Request("https://gateway.example/v1/echo", { method: "HEAD" }),
      config,
      async () =>
        new Response(null, {
          status,
          headers: { "content-length": "12" },
        }),
    );

    expect(response.status).toBe(status);
    expect(response.headers.get("content-length")).toBeNull();
  },
);

test.each(["12, 12", "-1", "abc", "1e3", "12.0", "+12", ""])(
  "HEAD rejects invalid upstream Content-Length %j",
  async (value) => {
    const response = await proxy(
      new Request("https://gateway.example/v1/echo", { method: "HEAD" }),
      config,
      async () =>
        new Response(null, {
          status: 200,
          headers: { "content-length": value },
        }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBeNull();
  },
);

test("HEAD does not restore encoded Content-Length when Content-Encoding is stripped", async () => {
  const response = await proxy(
    new Request("https://gateway.example/v1/echo", { method: "HEAD" }),
    config,
    async () =>
      new Response(null, {
        status: 200,
        headers: {
          "content-encoding": "gzip",
          "content-length": "123",
        },
      }),
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(response.headers.get("content-length")).toBeNull();
});

test("GET still strips an upstream Content-Length that disagrees with the buffered body", async () => {
  const response = await proxy(
    new Request("https://gateway.example/v1/echo", { method: "GET" }),
    config,
    async () =>
      new Response("abc", {
        status: 200,
        headers: { "content-length": "999" },
      }),
  );

  expect(response.status).toBe(200);
  expect(await response.text()).toBe("abc");
  expect(response.headers.get("content-length")).not.toBe("999");
});

test("paid HEAD requests preserve upstream Content-Length through the gateway", async () => {
  const { app, events } = harness({
    env: { LOG_ENABLED: "false" },
    upstream: async (request) => {
      expect(request.method).toBe("HEAD");
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-length": "321",
        },
      });
    },
  });

  const response = await app.request("/v1/echo", {
    method: "HEAD",
    headers: { "payment-signature": await signature(app) },
  });

  expect(response.status).toBe(200);
  expect(response.body).toBeNull();
  expect(response.headers.get("content-length")).toBe("321");
  expect(events).toEqual(["verify", "upstream", "settle"]);
});
