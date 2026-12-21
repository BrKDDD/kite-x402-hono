import { describe, expect, test } from "bun:test";
import {
  createIpFirewall,
  evaluateIpFilter,
  matchIpv4Cidr,
} from "../src/firewall.js";

/**
 * Independent reference model for IPv4 firewall decisions.
 *
 * The model uses BigInt octet arithmetic and its own rule parser. It never
 * calls the production matcher to derive an expected value. The two sides of
 * `matchIpv4Cidr` intentionally use different parsers: the IP side accepts
 * decimal octets with leading zeros, while the rule side uses strict IPv4
 * syntax. The model mirrors each side separately rather than assuming symmetry.
 *
 * This is coverage/regression work only. No production defect is claimed.
 */

type Verdict = {
  allowed: boolean;
  reason?: "blocked_by_blocklist" | "not_in_allowlist" | "invalid_ip";
};

type ParsedRule = {
  network: bigint;
  prefix: number | null;
};

const IPV4_SPACE = 1n << 32n;

function referenceIpToNumber(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^[0-9]+$/.test(part!)) return null;
    const octet = BigInt(part!);
    if (octet > 255n) return null;
    value = value * 256n + octet;
  }
  return value;
}

function referenceStrictIpToNumber(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part!)) return null;
    const octet = BigInt(part!);
    if (octet > 255n) return null;
    value = value * 256n + octet;
  }
  return value;
}

function numberToIp(value: bigint): string {
  const octets: string[] = [];
  for (let shift = 24n; shift >= 0n; shift -= 8n) {
    octets.push(String((value >> shift) & 255n));
  }
  return octets.join(".");
}

function referencePrefix(prefix: string): number | null {
  if (!/^[0-9]+$/.test(prefix)) return null;
  const value = BigInt(prefix);
  if (value > 32n) return null;
  return Number(value);
}

/** Parse a rule the way the shared rule parser does: trim outer whitespace. */
function referenceParseRuleForList(rule: string): ParsedRule | null {
  const parts = rule.trim().split("/");
  if (parts.length > 2) return null;
  const network = referenceStrictIpToNumber(parts[0] ?? "");
  if (network === null) return null;
  if (parts[1] === undefined) return { network, prefix: null };
  const prefix = referencePrefix(parts[1]!);
  if (prefix === null) return null;
  return { network, prefix };
}

/** Parse a rule the way matchIpv4Cidr does: split the raw rule first. */
function referenceParseRuleForDirectMatch(rule: string): ParsedRule | null {
  const rawParts = rule.split("/");
  const trimmedParts = rule.trim().split("/");
  if (rawParts.length > 2 || trimmedParts.length > 2) return null;

  const network = referenceStrictIpToNumber(rawParts[0] ?? "");
  if (network === null) return null;
  if (trimmedParts[1] === undefined) return { network, prefix: null };

  const validatedPrefix = referencePrefix(trimmedParts[1]!);
  if (validatedPrefix === null) return null;

  // Number() tolerates outer whitespace in the raw prefix segment.
  const rawPrefix = Number(rawParts[1]);
  if (!Number.isInteger(rawPrefix) || rawPrefix < 0 || rawPrefix > 32)
    return null;
  return { network, prefix: rawPrefix };
}

function referenceRuleMatches(ip: bigint, rule: ParsedRule): boolean {
  if (rule.prefix === null || rule.prefix === 32) return ip === rule.network;
  if (rule.prefix === 0) return true;
  const shift = BigInt(32 - rule.prefix);
  return ip >> shift === rule.network >> shift;
}

function referenceMatchIpv4Cidr(ip: string, rule: string): boolean {
  const ipNumber = referenceIpToNumber(ip);
  const parsed = referenceParseRuleForDirectMatch(rule);
  if (ipNumber === null || parsed === null) return false;
  return referenceRuleMatches(ipNumber, parsed);
}

function referenceCompileRules(
  rules: readonly string[] | undefined,
): ParsedRule[] | null {
  if (!rules || rules.length === 0) return null;
  return rules.map((rule) => {
    const parsed = referenceParseRuleForList(rule);
    if (!parsed) throw new Error(`Invalid firewall IP or CIDR: ${rule}`);
    return parsed;
  });
}

function referenceVerdict(
  client: string | null | undefined,
  allowRules: readonly string[] | undefined,
  blockRules: readonly string[] | undefined,
): Verdict {
  const allowlist = referenceCompileRules(allowRules);
  const blocklist = referenceCompileRules(blockRules);
  const clean = client?.trim();
  const ip = clean ? referenceStrictIpToNumber(clean) : null;
  if (ip === null) return { allowed: false, reason: "invalid_ip" };

  if (blocklist?.some((rule) => referenceRuleMatches(ip, rule))) {
    return { allowed: false, reason: "blocked_by_blocklist" };
  }
  if (allowlist && !allowlist.some((rule) => referenceRuleMatches(ip, rule))) {
    return { allowed: false, reason: "not_in_allowlist" };
  }
  return { allowed: true };
}

function boundaryCases(prefix: number): Array<[string, string, boolean]> {
  const shift = BigInt(32 - prefix);
  const network = prefix === 0 ? 0n : (0x12345678n >> shift) << shift;
  const hostMask = prefix === 32 ? 0n : (1n << shift) - 1n;
  const last = network | hostMask;
  const candidates = [network, last];
  if (hostMask > 0n) candidates.push(network + 1n, last - 1n);
  if (network > 0n) candidates.push(network - 1n);
  if (last < IPV4_SPACE - 1n) candidates.push(last + 1n);

  const rule = `${numberToIp(network)}/${prefix}`;
  return candidates.map((value) => {
    const ip = numberToIp(value);
    return [ip, rule, referenceMatchIpv4Cidr(ip, rule)] as const;
  });
}

describe("IPv4 CIDR boundary reference model", () => {
  test("every prefix length agrees at network, host and adjacent boundaries", () => {
    for (let prefix = 0; prefix <= 32; prefix++) {
      for (const [ip, rule, expected] of boundaryCases(prefix)) {
        expect(matchIpv4Cidr(ip, rule), `${ip} in ${rule}`).toBe(expected);
      }
    }
  });

  test("parser asymmetries and malformed rules agree with the model", () => {
    const cases: Array<[string, string]> = [
      ["10.0.0.1", "10.0.0.1"],
      ["10.0.0.2", "10.0.0.1"],
      ["10.0.0.1", "8.8.8.8"],
      ["010.0.0.1", "10.0.0.2"],
      ["010.0.0.1", "10.0.0.1"],
      ["10.0.0.1", "010.0.0.1"],
      ["010.0.0.1", "10.0.0.0/8"],
      ["10.0.0.1", " 10.0.0.0/8"],
      ["10.0.0.1", "10.0.0.0/8 "],
      ["10.0.0.1", "10.0.0.0/ 8"],
      ["10.0.0.1", "10.0.0.0/00"],
      ["10.0.0.1", "10.0.0.0/00000000000000000000000008"],
      ["10.0.0.1", "10.0.0.0/8/9"],
      ["10.0.0.1", "10.0.0.0/-1"],
      ["10.0.0.1", "10.0.0.0/1e1"],
      ["10.0.0.1", "10.0.0.0/33"],
      ["10.0.0.1", "::ffff:10.0.0.0/104"],
      ["::ffff:10.0.0.1", "10.0.0.0/8"],
      ["10.0.0.256", "10.0.0.0/8"],
      ["10.0.0", "10.0.0.0/8"],
    ];
    for (const [ip, rule] of cases) {
      expect(matchIpv4Cidr(ip, rule), `${ip} in ${rule}`).toBe(
        referenceMatchIpv4Cidr(ip, rule),
      );
    }
  });

  test("blocklist priority, allowlist admission and invalid clients match the model", () => {
    const configs = [
      { allowlist: undefined, blocklist: undefined },
      { allowlist: ["10.0.0.0/8"], blocklist: undefined },
      { allowlist: undefined, blocklist: ["192.168.0.0/16"] },
      {
        allowlist: ["10.0.0.0/8", "192.168.1.1"],
        blocklist: ["10.1.0.0/16"],
      },
      { allowlist: ["0.0.0.0/0"], blocklist: ["10.0.0.1"] },
    ];
    const clients = [
      "10.0.0.1",
      "10.1.2.3",
      "192.168.1.1",
      "192.168.2.1",
      "8.8.8.8",
      "not-an-ip",
      "",
      " 10.0.0.1 ",
    ];

    for (const config of configs) {
      for (const client of clients) {
        expect(
          evaluateIpFilter(client, config),
          `${client} with ${JSON.stringify(config)}`,
        ).toEqual(referenceVerdict(client, config.allowlist, config.blocklist));
      }
    }
  });

  test("installed firewall keeps the compiled rule snapshot", () => {
    const allowlist = ["10.0.0.0/8"];
    const blocklist = ["10.1.0.0/16"];
    const snapshotAllow = [...allowlist];
    const snapshotBlock = [...blocklist];
    const check = createIpFirewall({ allowlist, blocklist });
    expect(check).not.toBeNull();

    allowlist.length = 0;
    allowlist.push("0.0.0.0/0");
    blocklist.length = 0;

    for (const client of ["10.0.0.1", "10.1.2.3", "192.168.1.1", "not-an-ip"]) {
      expect(check!(client), client).toEqual(
        referenceVerdict(client, snapshotAllow, snapshotBlock),
      );
    }
  });

  test("invalid rules fail closed at configuration time", () => {
    const invalid = [
      "010.0.0.0/8",
      "10.0.0.0/33",
      "10.0.0.0/",
      "10.0.0.0/1/2",
      "garbage",
      "::1/129",
    ];
    for (const rule of invalid) {
      expect(() => createIpFirewall({ allowlist: [rule] })).toThrow(
        "Invalid firewall IP or CIDR",
      );
      expect(referenceParseRuleForList(rule)).toBeNull();
    }
  });
});
