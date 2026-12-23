import { expect, test } from "bun:test";
import {
  createApp,
  loadConfig,
  probeService,
  KITE_NETWORKS,
} from "../src/index.js";

type Network = "mainnet" | "testnet";
type Discovery = {
  pricing: { usd?: unknown; atomicAmount: string; payTo: string };
};
const networks: Network[] = ["mainnet", "testnet"];
const paths = ["/.well-known/x402", "/healthz", "/readyz"];

function gateway(network: Network) {
  const events: string[] = [];
  const config = loadConfig({
    PAY_TO: "0x1234567890123456789012345678901234567890",
    UPSTREAM_URL: "http://127.0.0.1:1",
    KITE_NETWORK: network,
    LOG_ENABLED: "false",
  });
  const unexpected = async () => {
    events.push("payment-or-upstream");
    throw new Error("Unexpected payment or upstream call");
  };
  const app = createApp(config, {
    facilitator: {
      getSupported: async () => ({
        kinds: [
          { x402Version: 2, scheme: "exact", network: config.chain.network },
        ],
        extensions: [],
        signers: {},
      }),
      verify: unexpected,
      settle: unexpected,
    },
    fetchUpstream: unexpected,
  });
  return { app, events };
}

async function inspect(network: Network, change: (body: Discovery) => void) {
  const { app, events } = gateway(network);
  const report = await probeService(
    { origin: "https://gateway.example", expectedNetwork: network },
    async (url, init) => {
      const path = new URL(url).pathname;
      const response = await app.fetch(new Request(url, init));
      if (path !== "/.well-known/x402") return response;
      const body = await response.json();
      change(body);
      return Response.json(body);
    },
  );
  expect(events).toEqual([]);
  return report;
}

async function inspectHTTP(
  network: Network,
  change: (body: Discovery) => void,
) {
  const { app, events } = gateway(network);
  const visited: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      visited.push(path);
      expect(request.method).toBe("GET");
      expect(request.headers.has("authorization")).toBe(false);
      expect(request.headers.has("payment-signature")).toBe(false);
      const response = await app.fetch(request);
      if (path !== "/.well-known/x402") return response;
      const body = await response.json();
      change(body);
      return Response.json(body);
    },
  });
  try {
    const report = await probeService({
      origin: server.url.origin,
      expectedNetwork: network,
    });
    expect(visited.sort()).toEqual(paths);
    expect(events).toEqual([]);
    return report;
  } finally {
    await server.stop(true);
  }
}

test("discovery price rejects contradictory USD and atomic amounts over real HTTP", async () => {
  // 两个网络都完成真实请求后再断言，原版首个失败不能掩盖另一网络。
  const reports = await Promise.all(
    networks.map((network) =>
      inspectHTTP(network, (body) => {
        body.pricing.usd = "$0.002";
      }),
    ),
  );
  for (const report of reports) {
    expect(report.ok).toBe(false);
    expect(report.checks.map((check) => check.code)).toEqual([
      "ok",
      "ok",
      "invalid_response",
    ]);
  }
});

test("discovery price rejects malformed supplied USD text", async () => {
  const invalid = [
    "garbage",
    "$0",
    "$-1",
    "$1e-3",
    "$0.0000001",
    "$" + (1n << 256n).toString(),
  ];
  const reports = await Promise.all(
    invalid.map((usd) =>
      inspect("testnet", (body) => {
        body.pricing.usd = usd;
      }),
    ),
  );
  expect(reports.map((report) => report.checks[2]?.code)).toEqual(
    invalid.map(() => "invalid_response"),
  );
});

test("discovery price rejects whitespace-only supplied USD text", async () => {
  const invalid = ["", " ", "   ", "\t", "\n", " \t\n "];
  const reports = await Promise.all(
    invalid.map((usd) =>
      inspect("testnet", (body) => {
        body.pricing.usd = usd;
      }),
    ),
  );
  expect(reports.map((report) => report.checks[2]?.code)).toEqual(
    invalid.map(() => "invalid_response"),
  );
});

test("discovery price rejects nonstring supplied USD without leaking remote content", async () => {
  const invalid = [null, false, 1, [], { remote: "private-discovery-value" }];
  const reports = await Promise.all(
    invalid.map((usd) =>
      inspect("testnet", (body) => {
        body.pricing.usd = usd;
      }),
    ),
  );
  expect(reports.map((report) => report.checks[2]?.code)).toEqual(
    invalid.map(() => "invalid_response"),
  );
  expect(JSON.stringify(reports)).not.toContain("private-discovery-value");
});

test("discovery price accepts consistent network-specific units without a merchant policy", async () => {
  const reports = await Promise.all(
    networks.map((network) =>
      inspect(network, (body) => {
        body.pricing.usd = " $0002.00 ";
        body.pricing.atomicAmount = (
          2n *
          10n ** BigInt(KITE_NETWORKS[network].decimals)
        ).toString();
        body.pricing.payTo = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
      }),
    ),
  );
  expect(reports.map((report) => report.ok)).toEqual([true, true]);
});

test("discovery price preserves omitted USD and leading-zero atomic compatibility", async () => {
  const reports = await Promise.all(
    networks.map((network) =>
      inspect(network, (body) => {
        delete body.pricing.usd;
        body.pricing.atomicAmount = "000" + body.pricing.atomicAmount;
      }),
    ),
  );
  expect(reports.map((report) => report.ok)).toEqual([true, true]);
});

test("discovery price rejects malformed atomic amounts without leaking remote content", async () => {
  const invalid = [
    "",
    " ",
    "garbage",
    "-1",
    "1.5",
    "1e3",
    "0x10",
    "private-discovery-atomic",
  ];
  const reports = await Promise.all(
    invalid.map((atomicAmount) =>
      inspect("testnet", (body) => {
        delete body.pricing.usd;
        body.pricing.atomicAmount = atomicAmount;
      }),
    ),
  );
  expect(reports.map((report) => report.checks[2]?.code)).toEqual(
    invalid.map(() => "invalid_response"),
  );
  expect(JSON.stringify(reports)).not.toContain("private-discovery-atomic");
});

for (const atomicAmount of ["000", " 001 ", " 000 "]) {
  test(`rejects zero or padded atomic price ${JSON.stringify(atomicAmount)}`, async () => {
    for (const network of networks) {
      const report = await inspect(network, (body) => {
        delete body.pricing.usd;
        body.pricing.atomicAmount = atomicAmount;
      });
      expect(report.checks[2]?.code).toBe("invalid_response");
    }
  });
}

test("discovery price keeps current gateway HTTP diagnostics unpaid and limited to public paths", async () => {
  const reports = await Promise.all(
    networks.map((network) => inspectHTTP(network, () => {})),
  );
  expect(reports.map((report) => report.ok)).toEqual([true, true]);
  expect(
    reports.every((report) => report.scope === "gateway-diagnostics-only"),
  ).toBe(true);
});
