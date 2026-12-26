import { describe, expect, test } from "bun:test";
import {
  createIpFirewall,
  evaluateIpFilter,
  matchIpv4Cidr,
  matchesIpRule,
  type IpFilterConfig,
} from "../src/firewall.js";

// JavaScript callers can pass values outside the declared string types. Filtering
// must deny them as invalid identities instead of throwing a TypeError or
// coercing objects that happen to expose string-like helpers.
const nonStringValues: [string, unknown][] = [
  ["number", 17],
  ["boolean", true],
  ["plain object", { ip: "10.0.0.7" }],
  ["array", ["10.0.0.7"]],
  ["boxed String", new String("10.0.0.7")],
  ["object with trim", { trim: () => "10.0.0.7" }],
  ["function", () => "10.0.0.7"],
  ["symbol", Symbol("ip")],
  ["bigint", 10n],
];

const invalidClientConfigs: IpFilterConfig[] = [
  { blocklist: ["10.0.0.0/8"] },
  { allowlist: ["0.0.0.0/0"] },
  {},
];

describe("firewall runtime client identity validation", () => {
  for (const [label, value] of nonStringValues) {
    test(`evaluateIpFilter denies non-string ${label}`, () => {
      for (const config of invalidClientConfigs) {
        expect(evaluateIpFilter(value as string, config)).toEqual({
          allowed: false,
          reason: "invalid_ip",
        });
      }
    });

    test(`createIpFirewall denies non-string ${label}`, () => {
      const check = createIpFirewall({ blocklist: ["10.0.0.0/8"] });
      expect(check).not.toBeNull();
      expect(check!(value as string)).toEqual({
        allowed: false,
        reason: "invalid_ip",
      });
    });

    test(`matchesIpRule rejects non-string client ${label}`, () => {
      expect(matchesIpRule(value as string, "10.0.0.0/8")).toBe(false);
      expect(matchesIpRule(value as string, "::/0")).toBe(false);
    });

    test(`matchIpv4Cidr rejects non-string client ${label}`, () => {
      expect(matchIpv4Cidr(value as string, "10.0.0.0/8")).toBe(false);
      expect(matchIpv4Cidr(value as string, "10.0.0.7")).toBe(false);
    });

    test(`matchesIpRule rejects non-string rule ${label}`, () => {
      expect(matchesIpRule("10.0.0.7", value as string)).toBe(false);
    });

    test(`matchIpv4Cidr rejects non-string rule ${label}`, () => {
      expect(matchIpv4Cidr("10.0.0.7", value as string)).toBe(false);
    });
  }

  test("existing string and missing identity behavior is unchanged", () => {
    for (const value of [null, undefined, "", "   ", "not-an-ip"]) {
      expect(evaluateIpFilter(value, { blocklist: ["10.0.0.0/8"] })).toEqual({
        allowed: false,
        reason: "invalid_ip",
      });
    }
    expect(
      evaluateIpFilter(" 10.0.0.7 ", { blocklist: ["10.0.0.0/8"] }),
    ).toEqual({ allowed: false, reason: "blocked_by_blocklist" });
    expect(
      evaluateIpFilter("192.168.1.7", { allowlist: ["10.0.0.0/8"] }),
    ).toEqual({ allowed: false, reason: "not_in_allowlist" });
    expect(evaluateIpFilter("192.168.1.7", {})).toEqual({ allowed: true });
    expect(matchesIpRule(" 10.0.0.7 ", "10.0.0.0/8")).toBe(true);
    expect(matchesIpRule("::ffff:10.0.0.7", "10.0.0.0/8")).toBe(true);
    expect(matchesIpRule("10.0.0.7", "::ffff:10.0.0.0/104")).toBe(true);
    expect(matchIpv4Cidr("10.0.0.7", "10.0.0.0/8")).toBe(true);
    expect(matchIpv4Cidr("10.0.0.7", "10.0.0.0/33")).toBe(false);
  });
});
