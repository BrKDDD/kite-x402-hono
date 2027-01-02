import { expect, test } from "bun:test";
import {
  KITE_NETWORKS,
  loadConfig,
  parsePrice,
  resolveNetwork,
} from "../src/index.js";

test("the shipped network table cannot replace, remove or add descriptors", () => {
  const mainnet = KITE_NETWORKS.mainnet;
  const testnet = KITE_NETWORKS.testnet;
  try {
    // 仅尝试修改显示名称；不构造交易或替换真实链/代币参数。
    expect(
      Reflect.set(KITE_NETWORKS, "mainnet", {
        ...mainnet,
        name: "local label",
      }),
    ).toBe(false);
    expect(Reflect.deleteProperty(KITE_NETWORKS, "testnet")).toBe(false);
    expect(Reflect.set(KITE_NETWORKS, "custom", testnet)).toBe(false);
    expect(Object.keys(KITE_NETWORKS)).toEqual(["mainnet", "testnet"]);
    expect(KITE_NETWORKS.mainnet).toBe(mainnet);
    expect(KITE_NETWORKS.testnet).toBe(testnet);
  } finally {
    // 原实现回放失败后也要还原模块状态，不能污染同进程其他测试。
    if (!Object.isFrozen(KITE_NETWORKS)) {
      Reflect.set(KITE_NETWORKS, "mainnet", mainnet);
      Reflect.set(KITE_NETWORKS, "testnet", testnet);
      Reflect.deleteProperty(KITE_NETWORKS, "custom");
    }
  }
});

test("both shared descriptors protect all existing fields at runtime", () => {
  for (const chain of Object.values(KITE_NETWORKS)) {
    const name = chain.name;
    try {
      expect(Reflect.set(chain, "name", "local label")).toBe(false);
      // 逐字段检查只读属性，不修改链ID、地址、小数位或签名域元数据。
      for (const field of Object.keys(chain)) {
        const descriptor = Object.getOwnPropertyDescriptor(chain, field);
        expect(descriptor?.writable).toBe(false);
        expect(descriptor?.configurable).toBe(false);
      }
      expect(chain.name).toBe(name);
    } finally {
      if (!Object.isFrozen(chain)) Reflect.set(chain, "name", name);
    }
  }
});

test("aliases, configuration and price parsing retain the shipped identities and values", () => {
  const aliases = [
    ["mainnet", "2366", 2366, "eip155:2366"],
    ["testnet", "2368", 2368, "eip155:2368"],
  ];
  for (const [index, key] of (["mainnet", "testnet"] as const).entries()) {
    const chain = KITE_NETWORKS[key];
    for (const alias of aliases[index]!)
      expect(resolveNetwork(alias)).toBe(chain);
    const config = loadConfig({
      KITE_NETWORK: key,
      PAY_TO: "0x0000000000000000000000000000000000000001",
      UPSTREAM_URL: "http://127.0.0.1:8081",
    });
    expect(config.chain).toBe(chain);
    expect(parsePrice("1.25", chain)).toEqual({
      asset: chain.asset,
      amount: key === "mainnet" ? "1250000" : "1250000000000000000",
      extra: { name: chain.name, version: chain.version },
    });
  }
  expect(resolveNetwork("unknown")).toBeUndefined();
});

test("caller-owned descriptor copies remain independently configurable", () => {
  const originalName = KITE_NETWORKS.testnet.name;
  const custom = { ...KITE_NETWORKS.testnet, name: "local label" };
  expect(Reflect.set(custom, "name", "another local label")).toBe(true);
  expect(parsePrice("1", custom).extra?.name).toBe("another local label");
  expect(KITE_NETWORKS.testnet.name).toBe(originalName);
  expect(Object.isFrozen(custom)).toBe(false);
});
