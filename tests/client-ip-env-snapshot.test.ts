import { expect, test } from "bun:test";
import { clientIpResolver } from "../src/client-ip.js";
import { harness, testConfig } from "./helpers.js";

type ResolverContext = Parameters<ReturnType<typeof clientIpResolver>>[0];

function contextWithPeer(
  nextPeer: () => unknown,
  headers: Record<string, string> = {},
): ResolverContext {
  const request = new Request("http://local/", { headers });
  return {
    env: {
      get clientIp() {
        return nextPeer();
      },
    },
    req: {
      raw: request,
      header: (name: string) => request.headers.get(name) ?? undefined,
    },
  } as unknown as ResolverContext;
}

function sequence(values: readonly unknown[]) {
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    next: () => values[Math.min(reads++, values.length - 1)],
  };
}

test("reads a getter-backed peer once and returns the validated first value", () => {
  const resolve = clientIpResolver(testConfig());
  const peer = sequence(["192.0.2.7", "192.0.2.7", 17]);
  expect(resolve(contextWithPeer(peer.next))).toBe("192.0.2.7");
  expect(peer.reads).toBe(1);
});

test("a getter-backed peer cannot switch identity between validation and return", () => {
  const resolve = clientIpResolver(testConfig());
  for (const values of [
    ["192.0.2.7", "192.0.2.7", "198.51.100.9"],
    ["192.0.2.7", "192.0.2.7", "not-an-ip"],
    ["192.0.2.7", "192.0.2.7"],
  ]) {
    const peer = sequence(values);
    expect(resolve(contextWithPeer(peer.next))).toBe("192.0.2.7");
    expect(peer.reads).toBe(1);
  }
});

test("a getter-backed peer cannot become trusted between validation and hop walking", () => {
  // The peer is first observed as an untrusted client. A later accessor read
  // must not switch it into a trusted proxy that honors X-Forwarded-For.
  const resolve = clientIpResolver(
    testConfig({
      TRUST_PROXY_HEADERS: "true",
      TRUSTED_PROXY_CIDRS: "10.0.0.0/8",
    }),
  );
  const peer = sequence(["203.0.113.9", "203.0.113.9", "10.0.0.1"]);
  const result = resolve(
    contextWithPeer(peer.next, { "x-forwarded-for": "198.51.100.42" }),
  );
  expect(result).toBe("203.0.113.9");
  expect(peer.reads).toBe(1);
});

test("a getter-backed trusted peer stays trusted for the whole resolution", () => {
  const resolve = clientIpResolver(
    testConfig({
      TRUST_PROXY_HEADERS: "true",
      TRUSTED_PROXY_CIDRS: "10.0.0.0/8",
    }),
  );
  const peer = sequence(["10.0.0.1", "10.0.0.1", "203.0.113.9"]);
  const result = resolve(
    contextWithPeer(peer.next, { "x-forwarded-for": "198.51.100.42" }),
  );
  expect(result).toBe("198.51.100.42");
  expect(peer.reads).toBe(1);
});

test("firewall and access log share one observed peer per consumer", async () => {
  const lines: string[] = [];
  const { app } = harness({
    env: { FIREWALL_ALLOWLIST: "192.0.2.1", LOG_ENABLED: "true" },
    logSink: (line) => lines.push(line),
  });
  const peer = sequence(["192.0.2.1", "192.0.2.1", "10.0.0.5"]);
  const response = await app.request("/v1/echo", undefined, {
    get clientIp() {
      return peer.next();
    },
  } as never);
  expect(response.status).toBe(402);
  expect(JSON.parse(lines[0]!).clientIp).toBe("192.0.2.1");
  // Firewall and access log each resolve once; neither sees a later getter read.
  expect(peer.reads).toBe(2);
});
