import { readFile } from "node:fs/promises";
import {
  compareAcceptanceChecks,
  compareAcceptanceOutcomes,
} from "./acceptance-comparison.js";

const usage =
  "Usage: bun dist/acceptance-compare.js BASELINE_SUMMARY_JSON CURRENT_SUMMARY_JSON";

async function readSummary(path: string, side: "Baseline" | "Current") {
  let text: string;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    text = decoder.decode(await readFile(path));
  } catch {
    throw new Error(`${side} summary could not be read as UTF-8.`);
  }
  const { parseAcceptanceEvidence } = await import("./acceptance-report.js");
  try {
    return parseAcceptanceEvidence(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid summary.";
    throw new Error(`${side}: ${message}`);
  }
}

async function runCli(args: string[]): Promise<number> {
  if (args.length === 1 && args[0] === "--help") {
    console.log(`${usage}\nCompare two saved summaries and print JSON.`);
    return 0;
  }
  const [baselinePath, currentPath] = args;
  if (
    args.length !== 2 ||
    !baselinePath ||
    !currentPath ||
    args.some((argument) => argument.startsWith("--"))
  ) {
    console.error(usage);
    return 1;
  }

  try {
    const baseline = await readSummary(baselinePath, "Baseline");
    const current = await readSummary(currentPath, "Current");
    const outcomes = compareAcceptanceOutcomes(baseline, current);
    const checks = compareAcceptanceChecks(baseline, current);
    console.log(
      JSON.stringify({
        baseline: { ok: baseline.ok, suites: baseline.suites },
        current: { ok: current.ok, suites: current.suites },
        outcomes,
        checks,
      }),
    );
    return 0;
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Comparison failed.",
    );
    return 1;
  }
}

if (import.meta.main) process.exitCode = await runCli(process.argv.slice(2));
