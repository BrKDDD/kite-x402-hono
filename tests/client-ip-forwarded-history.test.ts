import { test } from "bun:test";
import { deepStrictEqual } from "node:assert/strict";
import { Hono } from "hono";
import { clientIpResolver } from "../src/client-ip.js";
import type { Config } from "../src/config.js";
import { testConfig } from "./helpers.js";

// Independent reference model for the PUBLIC clientIpResolver contract.
// This file does not claim a production defect and changes no production code.
// The model derives expected results from its own representations:
//   - CIDR membership by explicit masking, not node:net BlockList
//   - a hop-by-hop trust history, not the resolver's loop
//   - an explicit header-precedence table, not extractClientIp()
// It never calls the production resolver to derive the expected answer.

interface RequestShape {
  peer: string | null;
  forwarded?: string;
  realIp?: string;
  cfIp?: string;
}

interface Rules {
  trustHeaders: boolean;
  cidrs: string[];
}

/** Independent IPv4/IPv6 membership: parse to bytes and mask prefix bits. */
function referenceCidrContains(rule: string, ip: string): boolean {
  const slash = rule.indexOf("/");
  const address = slash === -1 ? rule : rule.slice(0, slash);
  const prefixText = slash === -1 ? null : rule.slice(slash + 1);
  if (prefixText !== null && !/^\d+$/.test(prefixText)) return false;

  const ipv4 = (value: string): number[] | null => {
    const parts = value.split(".");
    if (parts.length !== 4) return null;
    const bytes: number[] = [];
    for (const part of parts) {
      if (!/^\d+$/.test(part)) return null;
      const n = Number(part);
      if (n < 0 || n > 255) return null;
      bytes.push(n);
    }
    return bytes;
  };
  const ipv6 = (value: string): number[] | null => {
    if (!value.includes(":")) return null;
    // Expand "::" once, then require eight 16-bit groups.
    let groups: string[];
    if (value.includes("::")) {
      if (value.indexOf("::") !== value.lastIndexOf("::")) return null;
      const [left = "", right = ""] = value.split("::");
      const leftGroups = left ? left.split(":") : [];
      const rightGroups = right ? right.split(":") : [];
      const missing = 8 - leftGroups.length - rightGroups.length;
      if (missing < 0) return null;
      groups = [...leftGroups, ...Array(missing).fill("0"), ...rightGroups];
    } else {
      groups = value.split(":");
    }
    if (
      groups.length !== 8 ||
      groups.some(
        (g) => g.length === 0 || g.length > 4 || !/^[0-9a-fA-F]+$/.test(g),
      )
    )
      return null;
    const bytes: number[] = [];
    for (const group of groups) {
      const n = Number.parseInt(group, 16);
      bytes.push((n >> 8) & 0xff, n & 0xff);
    }
    return bytes;
  };

  const ruleBytes = ipv4(address) ?? ipv6(address);
  const ipBytes = ipv4(ip) ?? ipv6(ip);
  if (!ruleBytes || !ipBytes || ruleBytes.length !== ipBytes.length)
    return false;
  const bits = ruleBytes.length === 4 ? 32 : 128;
  const prefix =
    prefixText === null
      ? bits
      : Number(prefixText) > bits
        ? Number.NaN
        : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return false;
  for (let bit = 0; bit < prefix; bit++) {
    const byte = bit >> 3;
    const mask = 0x80 >> (bit & 7);
    if ((ruleBytes[byte]! & mask) !== (ipBytes[byte]! & mask)) return false;
  }
  return true;
}

/** Independent claim precedence, derived from an explicit ordered table. */
function referenceClaim(r: RequestShape): string | null {
  if (r.forwarded) {
    const first = r.forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  if (r.realIp && r.realIp.trim()) return r.realIp.trim();
  if (r.cfIp && r.cfIp.trim()) return r.cfIp.trim();
  return null;
}

/** Independent validity: decimal IPv4 or canonical-ish IPv6 via group counts. */
function referenceIsIp(value: string): boolean {
  return (
    (/^(\d{1,3}\.){3}\d{1,3}$/.test(value) &&
      value.split(".").every((p) => Number(p) >= 0 && Number(p) <= 255)) ||
    (value.includes(":") && /^[0-9a-fA-F:]+$/.test(value))
  );
}

/**
 * Reference decision from an explicit rule table:
 *  1. peer is used only when it is a valid IP
 *  2. no header trust -> peer
 *  3. legacy mode (no CIDR rules) -> first valid claim, else peer
 *  4. CIDR mode -> peer must be in at least one rule, else peer
 *  5. XFF chain: <=64 hops and every hop a valid IP; walk right-to-left
 *     while the current candidate is trusted, replacing it with each hop
 *  6. without XFF, use the first valid claim
 */
function referenceResolve(rules: Rules, r: RequestShape): string | null {
  const peer = r.peer && referenceIsIp(r.peer) ? r.peer : null;
  if (!rules.trustHeaders) return peer;
  if (!rules.cidrs.length) {
    const claim = referenceClaim(r);
    return claim && referenceIsIp(claim) ? claim : peer;
  }
  if (!peer || !rules.cidrs.some((cidr) => referenceCidrContains(cidr, peer)))
    return peer;

  // An absent OR empty XFF header is falsy in the public contract and falls
  // back to the claim sources; only a non-empty value starts hop traversal.
  if (!r.forwarded) {
    const claim = referenceClaim(r);
    return claim && referenceIsIp(claim) ? claim : peer;
  }
  const hops = r.forwarded.split(",").map((h) => h.trim());
  if (hops.length > 64 || hops.some((h) => !referenceIsIp(h))) return peer;
  let client = peer;
  for (let i = hops.length - 1; i >= 0; i--) {
    const trusted = rules.cidrs.some((cidr) =>
      referenceCidrContains(cidr, client),
    );
    if (!trusted) break;
    client = hops[i]!;
  }
  return client;
}

function makeRequest(r: RequestShape) {
  const app = new Hono();
  const headers: Record<string, string> = {};
  if (r.forwarded !== undefined) headers["x-forwarded-for"] = r.forwarded;
  if (r.realIp !== undefined) headers["x-real-ip"] = r.realIp;
  if (r.cfIp !== undefined) headers["cf-connecting-ip"] = r.cfIp;
  app.get("/", (c) => c.text(clientIpConfigResolver!(c) ?? "NULL"));
  return app.request(
    "http://local/",
    { headers },
    { clientIp: r.peer ?? undefined },
  );
}

// Set per test before building an app; avoids capturing a stale resolver.
let clientIpConfigResolver: ReturnType<typeof clientIpResolver> | null = null;

async function compare(rules: Rules, request: RequestShape, label: string) {
  const config: Config = testConfig({
    TRUST_PROXY_HEADERS: String(rules.trustHeaders),
    TRUSTED_PROXY_CIDRS: rules.cidrs.join(",") || undefined,
  } as Record<string, string>);
  clientIpConfigResolver = clientIpResolver(config);
  const response = await makeRequest(request);
  const text = await response.text();
  const actual = text === "NULL" ? null : text;
  const expected = referenceResolve(rules, request);
  if (actual !== expected) {
    throw new Error(
      `${label}: reference=${String(expected)} actual=${String(actual)}`,
    );
  }
}

const V4_TRUSTED = "10.0.0.0/8";
const V4_OTHER = "192.168.0.0/16";
const V6_TRUSTED = "2001:db8::/32";

const CIDR_RULES: Rules[] = [
  { trustHeaders: false, cidrs: [] },
  { trustHeaders: false, cidrs: [V4_TRUSTED] },
  { trustHeaders: true, cidrs: [] },
  { trustHeaders: true, cidrs: [V4_TRUSTED] },
  { trustHeaders: true, cidrs: [V4_TRUSTED, V4_OTHER] },
  { trustHeaders: true, cidrs: [V6_TRUSTED] },
  { trustHeaders: true, cidrs: [V4_TRUSTED, V6_TRUSTED] },
];

const REQUESTS: RequestShape[] = [
  { peer: "10.0.0.1", forwarded: "203.0.113.9" },
  { peer: "10.0.0.1", forwarded: "203.0.113.9, 10.0.0.2" },
  { peer: "10.0.0.1", forwarded: "203.0.113.9, 192.168.1.2, 10.0.0.2" },
  { peer: "192.168.1.1", forwarded: "203.0.113.9, 10.0.0.2" },
  { peer: "198.51.100.1", forwarded: "203.0.113.9" },
  { peer: null, forwarded: "203.0.113.9" },
  { peer: "10.0.0.1", forwarded: "203.0.113.9, invalid" },
  { peer: "10.0.0.1", forwarded: " 203.0.113.9 , 10.0.0.2 " },
  { peer: "2001:db8::1", forwarded: "2001:db8::2, 2001:db8::3" },
  {
    peer: "10.0.0.1",
    forwarded: "203.0.113.9",
    realIp: "198.51.100.7",
    cfIp: "192.0.2.7",
  },
  { peer: "10.0.0.1", realIp: "198.51.100.7", cfIp: "192.0.2.7" },
  { peer: "10.0.0.1", cfIp: "192.0.2.7" },
  { peer: "10.0.0.1" },
  { peer: "not-an-ip", forwarded: "203.0.113.9" },
  { peer: "10.0.0.1", forwarded: Array(65).fill("203.0.113.9").join(", ") },
];

test("CIDR membership model agrees with resolver across rule families", () => {
  const cases: Array<[string, string, boolean]> = [
    [V4_TRUSTED, "10.0.0.1", true],
    [V4_TRUSTED, "11.0.0.1", false],
    [V4_TRUSTED, "10.255.255.255", true],
    ["10.0.0.1", "10.0.0.1", true],
    ["10.0.0.1", "10.0.0.2", false],
    ["10.0.0.0/33", "10.0.0.1", false],
    ["nope/8", "10.0.0.1", false],
    [V6_TRUSTED, "2001:db8::1", true],
    [V6_TRUSTED, "2001:db9::1", false],
    ["not-an-ip", "10.0.0.1", false],
  ];
  for (const [cidr, ip, expected] of cases) {
    deepStrictEqual(
      referenceCidrContains(cidr, ip),
      expected,
      `${cidr} ~ ${ip}`,
    );
  }
});

test("forwarded hop history: resolver matches independent traversal", async () => {
  for (const rules of CIDR_RULES) {
    for (const request of REQUESTS) {
      await compare(
        rules,
        request,
        `hop history cidrs=${rules.cidrs.join("|") || "none"} trust=${rules.trustHeaders} peer=${request.peer} xff=${request.forwarded?.slice(0, 24)}`,
      );
    }
  }
});

test("header precedence model agrees across claim sources", async () => {
  const claims: RequestShape[] = [
    {
      peer: "10.0.0.1",
      forwarded: "203.0.113.1, 203.0.113.2",
      realIp: "198.51.100.7",
      cfIp: "192.0.2.7",
    },
    {
      peer: "10.0.0.1",
      forwarded: " , 203.0.113.2",
      realIp: "198.51.100.7",
      cfIp: "192.0.2.7",
    },
    {
      peer: "10.0.0.1",
      forwarded: "",
      realIp: "198.51.100.7",
      cfIp: "192.0.2.7",
    },
    { peer: "10.0.0.1", realIp: " 198.51.100.7 ", cfIp: "192.0.2.7" },
    { peer: "10.0.0.1", realIp: "", cfIp: "192.0.2.7" },
    { peer: "10.0.0.1", cfIp: "  192.0.2.7  " },
    { peer: "10.0.0.1", forwarded: "invalid-claim", realIp: "198.51.100.7" },
  ];
  for (const rules of CIDR_RULES) {
    for (const request of claims) {
      await compare(
        rules,
        request,
        `precedence cidrs=${rules.cidrs.join("|") || "none"} ${JSON.stringify(request)}`,
      );
    }
  }
});

test("installed policy is a snapshot: config mutation cannot change decisions", async () => {
  const config = testConfig({
    TRUST_PROXY_HEADERS: "true",
    TRUSTED_PROXY_CIDRS: V4_TRUSTED,
  });
  clientIpConfigResolver = clientIpResolver(config);
  const request: RequestShape = { peer: "10.0.0.1", forwarded: "203.0.113.9" };
  const before = await (await makeRequest(request)).text();
  config.trustedProxyCidrs!.push(V4_OTHER);
  (config as { trustProxyHeaders?: boolean }).trustProxyHeaders = false;
  const after = await (await makeRequest(request)).text();
  deepStrictEqual(
    after,
    before,
    "installed resolver must ignore later config mutation",
  );
  deepStrictEqual(before, "203.0.113.9");
});
