import { expect, test } from "bun:test";
import { harness } from "./helpers.js";

/**
 * A fully valid x402 kind entry advertised by the facilitator for the
 * testnet Kite chain. Tests derive malformed variants from this baseline
 * so each case isolates a single invalid field.
 */
const kind = { network: "eip155:2368", scheme: "exact", x402Version: 2 };

/**
 * Simulates a real wire response by round-tripping through JSON, ensuring
 * non-JSON values (e.g. `undefined`) are dropped the same way an HTTP
 * facilitator response would be.
 */
const wire = (value: unknown) => JSON.parse(JSON.stringify(value));

/**
 * Asserts that `/readyz` reports the facilitator as unavailable for the
 * given `getSupported` payload. Malformed or rejected responses must map to
 * a 503 `facilitator_unavailable` body with `no-store` caching, and must not
 * emit any events (readiness checks are side-effect free).
 */
async function unavailable(value: unknown) {
  const { app, events } = harness({
    facilitator: { getSupported: async () => wire(value) },
  });
  const r = await app.request("/readyz");
  expect(r.status).toBe(503);
  expect(await r.json()).toEqual({
    ok: false,
    error: "facilitator_unavailable",
  });
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(events).toEqual([]);
}

/**
 * Asserts that a well-formed but unmatched advertisement yields the more
 * specific `network_not_offered` diagnostic while remaining side-effect free.
 */
async function networkNotOffered(kinds: unknown[]) {
  const { app, events } = harness({
    facilitator: { getSupported: async () => wire({ kinds }) },
  });
  const r = await app.request("/readyz");
  expect(r.status).toBe(503);
  expect(await r.json()).toEqual({
    ok: false,
    error: "network_not_offered",
    network: kind.network,
  });
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(events).toEqual([]);
}

/**
 * The top-level `getSupported` response must be an object containing a
 * `kinds` array. Anything else is treated as an unavailable facilitator
 * rather than surfacing an internal error.
 */
test("malformed supported containers report unavailable instead of internal error", async () => {
  for (const value of [
    null,
    undefined,
    true,
    0,
    "invalid",
    {},
    [],
    { kinds: null },
    { kinds: {} },
    { kinds: "invalid" },
  ])
    await unavailable(value);
});

/**
 * Individual entries inside `kinds` must satisfy the expected shape
 * (`network`, `scheme`, `x402Version`). Invalid entries are contained by
 * the availability boundary and reported as `facilitator_unavailable`.
 */
test("malformed kind entries are handled inside the availability boundary", async () => {
  for (const entry of [
    null,
    1,
    "exact",
    [],
    {},
    { ...kind, network: 1 },
    { ...kind, scheme: null },
    { ...kind, x402Version: "2" },
    { ...kind, x402Version: 1.5 },
    { ...kind, x402Version: 0 },
  ])
    await unavailable({ kinds: [entry] });
});

/**
 * A single malformed entry invalidates the whole advertisement, even when a
 * valid alternative is present. This prevents partial/corrupt facilitator
 * responses from being silently accepted.
 */
test("a valid alternative cannot hide a malformed supported entry", async () => {
  await unavailable({ kinds: [kind, null] });
});

/**
 * Well-formed entries that simply do not match the configured network,
 * scheme, or x402 version yield `network_not_offered` instead of the
 * generic `facilitator_unavailable` diagnostic.
 */
test("valid but unmatched offerings retain network_not_offered", async () => {
  for (const kinds of [
    [],
    [{ ...kind, x402Version: 1 }],
    [{ ...kind, scheme: "other" }],
    [{ ...kind, network: "eip155:9999" }],
  ])
    await networkNotOffered(kinds);
});

/**
 * Valid advertisements for both configured networks are accepted, and
 * forward-compatible extra fields on the response or kind entries are
 * ignored rather than rejected.
 */
test("valid mainnet/testnet advertisements and unknown extra fields stay accepted", async () => {
  for (const network of ["mainnet", "testnet"]) {
    const chain = network === "mainnet" ? "eip155:2366" : "eip155:2368";
    const { app, events } = harness({
      env: { KITE_NETWORK: network },
      facilitator: {
        getSupported: async () =>
          wire({
            kinds: [{ ...kind, network: chain, extra: { future: true } }],
            future: "allowed",
          }),
      },
    });
    const r = await app.request("/readyz");
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.network).toBe(chain);
    expect(body.asset).toBe(network === "mainnet" ? "USDC.e" : "pieUSD");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(events).toEqual([]);
  }
});

/**
 * Maintenance mode short-circuits readiness before the facilitator is
 * consulted, so malformed facilitator data is never fetched or surfaced.
 */
test("maintenance still short-circuits malformed facilitator data", async () => {
  let calls = 0;
  const { app, events } = harness({
    env: { MAINTENANCE_MODE: "true" },
    facilitator: {
      getSupported: async () => {
        calls++;
        return wire(null);
      },
    },
  });
  const r = await app.request("/readyz");
  expect(r.status).toBe(503);
  expect(await r.json()).toEqual({ ok: false, error: "maintenance_mode" });
  expect(calls).toBe(0);
  expect(events).toEqual([]);
});

/**
 * When `getSupported` throws, `/readyz` must not leak the underlying error
 * message; it reports only the generic `facilitator_unavailable` diagnostic.
 */
test("rejected calls expose only the existing unavailable diagnostic", async () => {
  const { app, events } = harness({
    facilitator: {
      getSupported: async () => {
        throw Error("private diagnostic fixture");
      },
    },
  });
  const r = await app.request("/readyz");
  expect(r.status).toBe(503);
  expect(await r.json()).toEqual({
    ok: false,
    error: "facilitator_unavailable",
  });
  expect(events).toEqual([]);
});

/**
 * Readiness checks are stateless with respect to facilitator payloads: a
 * malformed response on one request must not cache or poison the result of
 * subsequent valid checks.
 */
test("a malformed response does not poison later valid readiness checks", async () => {
  let calls = 0;
  const { app, events } = harness({
    facilitator: {
      getSupported: async () => {
        calls++;
        return calls === 1 ? wire({ kinds: [null] }) : wire({ kinds: [kind] });
      },
    },
  });

  const bad = await app.request("/readyz");
  expect(bad.status).toBe(503);
  expect(await bad.json()).toEqual({
    ok: false,
    error: "facilitator_unavailable",
  });

  const good = await app.request("/readyz");
  expect(good.status).toBe(200);
  const body = await good.json();
  expect(body.network).toBe(kind.network);
  expect(calls).toBe(2);
  expect(events).toEqual([]);
});
