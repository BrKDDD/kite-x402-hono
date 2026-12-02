import { expect, test } from "bun:test";
import { proxy, readLimited } from "../src/proxy.js";
import type { Config } from "../src/config.js";
import { KITE_NETWORKS } from "../src/networks.js";

const testConfig: Config = {
  payTo: "0x1234567890123456789012345678901234567890",
  chain: KITE_NETWORKS.testnet,
  upstream: "https://upstream.example",
  price: "0.001",
  facilitatorUrl: "https://facilitator.pieverse.io/v2",
  authHeader: "authorization",
  authValue: "",
  description: "test",
  port: 8080,
  timeoutMs: 1000,
  maxBodyBytes: 1024,
};

test("readLimited unblocks immediately when aborted mid-read on an uncooperative stream", async () => {
  const controller = new AbortController();
  const stalledStream = {
    getReader: () => ({
      read: () => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {}),
      cancel: () => {
        throw new Error("hostile cancel");
      },
      releaseLock: () => {},
    }),
  } as unknown as ReadableStream<Uint8Array>;

  const timer = setTimeout(() => controller.abort(), 15);
  try {
    await expect(
      Promise.race([
        readLimited(stalledStream, 64, controller.signal),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("readLimited hung")), 500),
        ),
      ]),
    ).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    clearTimeout(timer);
  }
});

test("readLimited rejects NaN and negative byte limits", async () => {
  const oneByteStream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(new Uint8Array([1, 2, 3, 4]));
      ctrl.close();
    },
  });
  await expect(readLimited(oneByteStream, Number.NaN)).rejects.toBeInstanceOf(
    RangeError,
  );
  await expect(readLimited(null, -1)).rejects.toBeInstanceOf(RangeError);
});

test("proxy keeps upstream_redirect_refused diagnostic when redirect body cleanup throws", async () => {
  const hostileRedirect = {
    status: 302,
    headers: new Headers({ location: "https://redirect.example" }),
    body: {
      cancel() {
        throw new Error("cancel failure");
      },
    },
  } as unknown as Response;

  const response = await proxy(
    new Request("https://gateway.example/v1/echo"),
    testConfig,
    async () => hostileRedirect,
  );
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: "upstream_redirect_refused" });
});
