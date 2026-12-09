import type { AssetAmount, Network } from "@x402/core/types";

export interface KiteNetwork {
  readonly network: Network;
  readonly asset: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly name: string;
  readonly version: string;
}

// Network constants follow gokite-ai/kite-x402-services (see NOTICE).
// 固定共享默认值的运行时只读边界；调用方自有描述和配置对象仍可独立复制。
export const KITE_NETWORKS = Object.freeze({
  mainnet: Object.freeze({
    network: "eip155:2366",
    asset: "0x7aB6f3ed87C42eF0aDb67Ed95090f8bF5240149e",
    symbol: "USDC.e",
    decimals: 6,
    name: "Bridged USDC (Kite AI)",
    version: "2",
  } as const),
  testnet: Object.freeze({
    network: "eip155:2368",
    asset: "0x38129cf4CE5E183eFF248F42A7D345Bb1B47621A",
    symbol: "pieUSD",
    decimals: 18,
    name: "pieUSD",
    version: "1",
  } as const),
} as const satisfies Record<string, KiteNetwork>);

export function parsePrice(price: string, chain: KiteNetwork): AssetAmount {
  const decimals = chain.decimals;
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 77) {
    throw new Error("Token decimals must be an integer between 0 and 77");
  }
  const value = price.trim().replace(/^\$/, "");
  if (!/^\d+(?:\.\d{1,6})?$/.test(value) || value.length > 40) {
    throw new Error(
      "PRICE_USD must be a positive decimal with at most 6 fractional digits",
    );
  }
  const [whole = "0", fractional = ""] = value.split(".");
  if (fractional.length > decimals) {
    throw new Error(`PRICE_USD cannot exceed ${decimals} fractional digits`);
  }
  const units = BigInt(whole + fractional.padEnd(decimals, "0"));
  if (units <= 0n) throw new Error("PRICE_USD must be greater than zero");
  if (units >= 1n << 256n) throw new Error("PRICE_USD exceeds uint256 range");
  return {
    asset: chain.asset,
    amount: units.toString(),
    extra: { name: chain.name, version: chain.version },
  };
}

/**
 * Resolves a Kite network descriptor from symbolic names ('mainnet', 'testnet'),
 * numeric EVM chain IDs (2366, 2368), or CAIP-2 network identifiers ('eip155:2366', 'eip155:2368').
 */
export function resolveNetwork(
  identifier: string | number,
): KiteNetwork | undefined {
  const norm = String(identifier).trim().toLowerCase();
  if (norm === "mainnet" || norm === "2366" || norm === "eip155:2366") {
    return KITE_NETWORKS.mainnet;
  }
  if (norm === "testnet" || norm === "2368" || norm === "eip155:2368") {
    return KITE_NETWORKS.testnet;
  }
  return undefined;
}
