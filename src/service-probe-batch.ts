import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolveNetwork } from "./networks.js";
import {
  probeService,
  validateServiceProbe,
  formatServiceProbe,
  type ServiceProbeOptions,
  type ServiceProbeReport,
} from "./service-probe.js";

const MAX_BYTES = 16384;
const MAX_SERVICES = 20;
const DEFAULT_CONCURRENCY = 3;

export interface BatchProbeResult {
  line: number;
  origin: string;
  ok: boolean;
  report?: ServiceProbeReport;
  error?: string;
}

export interface BatchProbeReport {
  ok: boolean;
  scope: "gateway-diagnostics-only";
  expectedNetwork: string;
  total: number;
  passed: number;
  failed: number;
  results: BatchProbeResult[];
}

export interface BatchProbeOptions extends Omit<ServiceProbeOptions, "origin"> {
  /** Maximum number of gateways checked at the same time (1–20; default 3). */
  concurrency?: number;
}

type FetchProbe = Parameters<typeof probeService>[1];

async function readList(path: string): Promise<string> {
  try {
    // Open without blocking so a FIFO can be rejected as a non-regular file.
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error();
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(
          bytes,
          length,
          bytes.length - length,
          null,
        );
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > MAX_BYTES) throw new Error();
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes.subarray(0, length));
      return text.startsWith("\uFEFF") ? text.slice(1) : text;
    } finally {
      await file.close();
    }
  } catch {
    throw new Error(
      "Services file must be a readable regular UTF-8 file of at most 16384 bytes.",
    );
  }
}

/** Read and validate the entire list before probing up to three gateways at once. */
export async function probeServicesFile(
  path: string,
  options: BatchProbeOptions,
  fetchFn?: FetchProbe,
): Promise<BatchProbeReport> {
  const chain = resolveNetwork(options.expectedNetwork);
  if (!chain)
    throw new Error("Select an expected Kite mainnet or testnet network.");
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  if (
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > MAX_SERVICES
  )
    throw new Error("Probe concurrency must be an integer in 1–20.");

  const text = await readList(path);
  const entries: { line: number; origin: string }[] = [];
  const seen = new Map<string, number>();
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = index + 1;
    const raw = lines[index]!.replace(/\r$/, "");
    const value = raw.trim();
    if (!value || value.startsWith("#")) continue;
    if (entries.length >= MAX_SERVICES)
      throw new Error("Services file must contain at most 20 gateways.");
    if (/[\u0000-\u001f\u007f]/.test(value))
      throw new Error("Invalid service origin on line " + line + ".");

    const probeOptions: ServiceProbeOptions = {
      origin: value,
      expectedNetwork: options.expectedNetwork,
      ...(options.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : {}),
      ...(options.checkPriceConsistency !== undefined
        ? { checkPriceConsistency: options.checkPriceConsistency }
        : {}),
    };
    try {
      validateServiceProbe(probeOptions);
    } catch {
      throw new Error(
        "Invalid service origin or probe options on line " + line + ".",
      );
    }
    const origin = new URL(value).origin;
    const previous = seen.get(origin);
    if (previous !== undefined)
      throw new Error(
        "Duplicate service origin on line " +
          line +
          " (first listed on line " +
          previous +
          ").",
      );
    seen.set(origin, line);
    entries.push({ line, origin });
  }
  if (entries.length === 0)
    throw new Error("Services file must contain at least one gateway.");

  const results: BatchProbeResult[] = new Array(entries.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < entries.length) {
      const index = next++;
      const entry = entries[index]!;
      try {
        const report = await probeService(
          {
            origin: entry.origin,
            expectedNetwork: options.expectedNetwork,
            ...(options.timeoutMs !== undefined
              ? { timeoutMs: options.timeoutMs }
              : {}),
            ...(options.checkPriceConsistency !== undefined
              ? { checkPriceConsistency: options.checkPriceConsistency }
              : {}),
          },
          fetchFn,
        );
        results[index] = {
          line: entry.line,
          origin: entry.origin,
          ok: report.ok,
          report,
        };
      } catch {
        results[index] = {
          line: entry.line,
          origin: entry.origin,
          ok: false,
          error: "Service probe failed.",
        };
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, entries.length) }, () =>
      worker(),
    ),
  );
  const passed = results.filter((result) => result.ok).length;
  return {
    ok: passed === results.length,
    scope: "gateway-diagnostics-only",
    expectedNetwork: chain.network,
    total: results.length,
    passed,
    failed: results.length - passed,
    results,
  };
}

export function formatBatchProbe(report: BatchProbeReport): string {
  return [
    "Service diagnostics: " +
      report.passed +
      " of " +
      report.total +
      " gateways passed.",
    ...report.results.map(
      (result) =>
        "\nLine " +
        result.line +
        ": " +
        result.origin +
        "\n" +
        (result.report
          ? formatServiceProbe(result.report)
          : (result.error ?? "Service probe failed.")),
    ),
  ].join("\n");
}
