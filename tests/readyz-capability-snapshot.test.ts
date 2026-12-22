import { expect, test } from "bun:test";
import { harness } from "./helpers.js";

test("readyz reads the capability list once for validation and matching", async () => {
  let listReads = 0;
  const supported = {
    get kinds() {
      listReads++;
      return listReads === 1
        ? [{ x402Version: 2, scheme: "exact", network: "eip155:2368" }]
        : "changed-after-first-read";
    },
    extensions: [],
    signers: {},
  };
  const { app, events } = harness({
    facilitator: {
      getSupported: async () => supported as never,
    },
  });

  const response = await app.request("/readyz");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    ok: true,
    network: "eip155:2368",
    asset: "pieUSD",
    price: "$0.001",
  });
  expect(listReads).toBe(1);
  expect(events).toEqual([]);
});

test("readyz validates and matches the same kind field snapshot", async () => {
  const reads = { network: 0, scheme: 0, x402Version: 0 };
  const kind = {
    get x402Version() {
      reads.x402Version++;
      return 2;
    },
    get scheme() {
      reads.scheme++;
      return "exact";
    },
    get network() {
      reads.network++;
      return reads.network === 1 ? "eip155:9999" : "eip155:2368";
    },
  };
  const { app, events } = harness({
    facilitator: {
      getSupported: async () =>
        ({ kinds: [kind], extensions: [], signers: {} }) as never,
    },
  });

  const response = await app.request("/readyz");
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    ok: false,
    error: "network_not_offered",
    network: "eip155:2368",
  });
  expect(reads).toEqual({ network: 1, scheme: 1, x402Version: 1 });
  expect(events).toEqual([]);
});

test("readyz stays inside the availability boundary when a later field read fails", async () => {
  let networkReads = 0;
  const kind = {
    x402Version: 2,
    scheme: "exact",
    get network() {
      networkReads++;
      if (networkReads > 1) throw new Error("private second-read failure");
      return "eip155:2368";
    },
  };
  const { app, events } = harness({
    facilitator: {
      getSupported: async () =>
        ({ kinds: [kind], extensions: [], signers: {} }) as never,
    },
  });

  const response = await app.request("/readyz");
  expect(response.status).toBe(200);
  expect((await response.json()).ok).toBe(true);
  expect(networkReads).toBe(1);
  expect(events).toEqual([]);
});

test("readyz fails closed when the capability kinds list is null", async () => {
  const { app, events } = harness({
    facilitator: {
      getSupported: async () =>
        ({ kinds: null, extensions: [], signers: {} }) as never,
    },
  });

  const response = await app.request("/readyz");
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    ok: false,
    error: "network_not_offered",
    network: "eip155:2368",
  });
  expect(events).toEqual([]);
});

test("readyz fails closed when the capability kinds payload is not an array", async () => {
  const { app, events } = harness({
    facilitator: {
      getSupported: async () =>
        ({ kinds: { length: 1 }, extensions: [], signers: {} }) as never,
    },
  });

  const response = await app.request("/readyz");
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    ok: false,
    error: "network_not_offered",
    network: "eip155:2368",
  });
  expect(events).toEqual([]);
});
