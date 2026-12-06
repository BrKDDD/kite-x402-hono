import { expect, test, spyOn } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  formatDeliveryReport,
  runDeliveryAcceptance,
  type DeliveryAcceptanceReport,
} from "../src/delivery-acceptance.js";

test("delivery acceptance checks HTTP outcomes and simulated call order", async () => {
  const r = await runDeliveryAcceptance();
  expect(r.ok).toBe(true);
  expect(r.scope).toBe("simulated-delivery-only");
  expect(r.scenarios).toEqual([
    { name: "unpaid", ok: true, status: 402, events: [] },
    { name: "invalid_payment", ok: true, status: 402, events: ["verify"] },
    {
      name: "success",
      ok: true,
      status: 200,
      events: ["verify", "upstream", "settle"],
    },
    {
      name: "upstream_failure",
      ok: true,
      status: 503,
      events: ["verify", "upstream"],
    },
    {
      name: "settlement_refused",
      ok: true,
      status: 402,
      events: ["verify", "upstream", "settle"],
    },
  ]);
});
test("delivery runs are independent and repeatable", async () => {
  const [a, b] = await Promise.all([
    runDeliveryAcceptance(),
    runDeliveryAcceptance(),
  ]);
  expect(a.ok).toBe(true);
  expect(a).toEqual(b);
});
test("binding errors fail all cases without disclosing raw errors", async () => {
  const mock = spyOn(Bun, "serve").mockImplementation(() => {
    throw new Error("PRIVATE");
  });
  try {
    const r = await runDeliveryAcceptance();
    expect(r.ok).toBe(false);
    expect(r.scenarios.every((s) => !s.ok)).toBe(true);
    expect(JSON.stringify(r)).not.toContain("PRIVATE");
  } finally {
    mock.mockRestore();
  }
});
test("standalone delivery uses isolated config, reports JSON and exits", async () => {
  const p = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(new URL("../src/delivery-acceptance.ts", import.meta.url)),
      "--json",
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      env: {
        PATH: process.env.PATH,
        KITE_NETWORK: "invalid",
        PAY_TO: "private",
        MAINTENANCE_MODE: "true",
      },
    },
  );
  const timer = setTimeout(() => p.kill(), 15000);
  try {
    const output = await new Response(p.stdout).text();
    expect(await p.exited).toBe(0);
    expect(JSON.parse(output).ok).toBe(true);
    expect(output).not.toContain("private");
  } finally {
    clearTimeout(timer);
    p.kill();
  }
});

test("paid retries preserve cached delivery and safely recover upstream failures", async () => {
  const r = await runDeliveryAcceptance();
  expect(r.retries).toEqual([
    {
      name: "cached_success",
      ok: true,
      statuses: [200, 200],
      events: ["verify", "upstream", "settle"],
    },
    {
      name: "upstream_recovery",
      ok: true,
      statuses: [503, 200, 200],
      events: ["verify", "upstream", "verify", "upstream", "settle"],
    },
    {
      name: "refused_nonce",
      ok: true,
      statuses: [402, 402],
      events: ["verify", "upstream", "settle"],
    },
  ]);
  expect(r.ok).toBe(true);
});

async function runWithStopFailure(
  stop: (server: ReturnType<typeof Bun.serve>) => unknown | Promise<unknown>,
) {
  const realServe = Bun.serve;
  const mock = spyOn(Bun, "serve").mockImplementation(((
    options: Parameters<typeof Bun.serve>[0],
  ) => {
    const server = realServe(options);
    return {
      url: server.url,
      stop: () => stop(server),
    } as unknown as ReturnType<typeof Bun.serve>;
  }) as typeof Bun.serve);
  try {
    return await runDeliveryAcceptance();
  } finally {
    mock.mockRestore();
  }
}

const expectedCleanupFailures: DeliveryAcceptanceReport["cleanupFailures"] = [
  "unpaid",
  "invalid_payment",
  "success",
  "upstream_failure",
  "settlement_refused",
];

test("synchronous cleanup exceptions do not replace a correct delivery verdict", async () => {
  const r = await runWithStopFailure((server) => {
    server.stop(true);
    throw new Error("PRIVATE_STOP");
  });
  // Each scenario's HTTP outcome and call order were correct; a stop() error
  // is a cleanup problem, not a delivery verdict.
  expect(r.scenarios.every((scenario) => scenario.ok)).toBe(true);
  expect(r.cleanupFailures).toEqual(expectedCleanupFailures);
  expect(r.ok).toBe(false);
  expect(JSON.stringify(r)).not.toContain("PRIVATE_STOP");
});

test("rejected cleanup promises do not replace a correct delivery verdict", async () => {
  const r = await runWithStopFailure(async (server) => {
    await server.stop(true);
    throw new Error("PRIVATE_REJECT");
  });
  expect(r.scenarios.every((scenario) => scenario.ok)).toBe(true);
  expect(r.cleanupFailures).toEqual(expectedCleanupFailures);
  expect(r.ok).toBe(false);
  expect(JSON.stringify(r)).not.toContain("PRIVATE_REJECT");
});

test("human-readable delivery output surfaces cleanup failures", async () => {
  const report = await runDeliveryAcceptance();
  const output = formatDeliveryReport({
    ...report,
    cleanupFailures: ["unpaid"],
  });
  expect(output).toContain("FAIL cleanup unpaid: server.stop(true) failed");
  expect(output).toContain("PASS unpaid: no payment calls");
});

test("response body cleanup failures do not invalidate an unpaid challenge", async () => {
  const realFetch = globalThis.fetch;
  let intercepted = false;
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input,
    init,
  ) => {
    const response = await realFetch(input, init);
    if (!intercepted && response.status === 402) {
      intercepted = true;
      // Use a Proxy with the original Response as receiver so headers/status
      // keep working; only the body getter is hostile.
      return new Proxy(response, {
        get(target, property) {
          if (property === "body") throw new Error("PRIVATE_CANCEL");
          return Reflect.get(target, property, target);
        },
      });
    }
    return response;
  }) as typeof fetch);
  try {
    const r = await runDeliveryAcceptance();
    expect(intercepted).toBe(true);
    expect(r.scenarios[0]).toEqual({
      name: "unpaid",
      ok: true,
      status: 402,
      events: [],
    });
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain("PRIVATE_CANCEL");
  } finally {
    mock.mockRestore();
  }
});

test("replay transport failure retains the initial attempt and observed retry evidence", async () => {
  const realFetch = globalThis.fetch;
  let recoveryUrl: string | undefined;
  let recoveryCalls = 0;
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input,
    init,
  ) => {
    const url = String(input);
    if (url === recoveryUrl && ++recoveryCalls === 2)
      throw new Error("PRIVATE_REPLAY_FAILURE");
    const response = await realFetch(input, init);
    if (response.status === 503) recoveryUrl = url;
    return response;
  }) as typeof fetch);
  try {
    const report = await runDeliveryAcceptance();
    expect(recoveryCalls).toBe(2);
    expect(report.ok).toBe(false);
    expect(
      report.scenarios.find((entry) => entry.name === "upstream_failure"),
    ).toEqual({
      name: "upstream_failure",
      ok: false,
      status: 503,
      events: ["verify", "upstream"],
    });
    expect(
      report.retries.find((entry) => entry.name === "upstream_recovery"),
    ).toEqual({
      name: "upstream_recovery",
      ok: false,
      statuses: [503, 200],
      events: ["verify", "upstream", "verify", "upstream", "settle"],
    });
    expect(JSON.stringify(report)).not.toContain("PRIVATE_REPLAY_FAILURE");
  } finally {
    mock.mockRestore();
  }
});
