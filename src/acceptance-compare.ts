import { readFile } from "node:fs/promises";
import {
  type AcceptanceCheckComparison,
  type AcceptanceOutcomeComparison,
  compareAcceptanceChecks,
  compareAcceptanceOutcomes,
} from "./acceptance-comparison.js";

const usage =
  "Usage: bun dist/acceptance-compare.js BASELINE_SUMMARY_JSON CURRENT_SUMMARY_JSON [--json] [--fail-on-regression] [--require-current-pass] [--fail-on-removed]";

async function readSummary(path: string, side: "Baseline" | "Current") {
  let text: string;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const bytes =
      path === "-" ? await Bun.stdin.arrayBuffer() : await readFile(path);
    text = decoder.decode(bytes);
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

function resultLabel(ok: boolean): string {
  return ok ? "PASS" : "FAIL";
}

function formatStatusChange(
  change: AcceptanceOutcomeComparison["overall"],
): string {
  return `${resultLabel(change.before)} -> ${resultLabel(change.after)} (${change.change.toUpperCase()})`;
}

function escapeHumanCheckName(name: string): string {
  return (
    name
      // Escape literal backslashes before introducing escapes for controls.
      .replace(/\\/g, "\\\\")
      .replace(/\r\n/g, "\\r\\n")
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029")
      // Escape remaining C0/C1 controls (for example ESC, BEL and C1 CSI) so an
      // untrusted check name cannot inject terminal control sequences.
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, (ch) => {
        return `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
      })
  );
}

export function formatAcceptanceComparison(
  baseline: { ok: boolean },
  current: { ok: boolean },
  outcomes: AcceptanceOutcomeComparison,
  checks: AcceptanceCheckComparison[],
): string {
  const counts = new Map<string, number>();
  for (const check of checks) {
    counts.set(check.change, (counts.get(check.change) ?? 0) + 1);
  }
  const changeOrder = [
    "regressed",
    "recovered",
    "reason_changed",
    "added",
    "removed",
    "unchanged",
  ];
  const summary = changeOrder
    .filter((change) => counts.has(change))
    .map((change) => `${change} ${counts.get(change)}`)
    .join(", ");
  const lines = [
    "Acceptance comparison",
    `Baseline overall: ${resultLabel(baseline.ok)}`,
    `Current overall: ${resultLabel(current.ok)}`,
    `Overall change: ${formatStatusChange(outcomes.overall)}`,
    "",
    "Suites",
    `diagnostics: ${formatStatusChange(outcomes.suites.diagnostics)}`,
    `delivery: ${formatStatusChange(outcomes.suites.delivery)}`,
    "",
    `Checks: ${summary || "no checks"}`,
  ];
  const changedChecks = checks.filter((check) => check.change !== "unchanged");
  if (changedChecks.length > 0) {
    lines.push("", "Changed checks");
    for (const check of changedChecks) {
      const before = check.before
        ? `${resultLabel(check.before.ok)} / ${check.before.reason}`
        : "absent";
      const after = check.after
        ? `${resultLabel(check.after.ok)} / ${check.after.reason}`
        : "absent";
      lines.push(
        `- ${check.suite} / ${escapeHumanCheckName(check.name)}: ${check.change} (${before} -> ${after})`,
      );
    }
  }
  return lines.join("\n");
}

async function runCli(args: string[]): Promise<number> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(
      `${usage}\nCompare two saved summaries. Human-readable output is the default.\nUse - for one input read from stdin.\n--json  Print the comparison as JSON.\n--fail-on-regression  Exit 2 if the overall result, a suite or a check changed from PASS to FAIL.\n--require-current-pass  Exit 2 if current.ok is false, including persistent failures.\n--fail-on-removed  Exit 2 if a baseline check is missing from the same suite in the current summary.\n-h, --help  Print this help and exit.\nCompleted comparisons otherwise exit 0. Invalid arguments or inputs exit 1.`,
    );
    return 0;
  }
  const jsonOutput = args.includes("--json");
  const failOnRegression = args.includes("--fail-on-regression");
  const requireCurrentPass = args.includes("--require-current-pass");
  const failOnRemoved = args.includes("--fail-on-removed");
  const flags = [
    "--json",
    "--fail-on-regression",
    "--require-current-pass",
    "--fail-on-removed",
  ];
  const paths = args.filter((argument) => !flags.includes(argument));
  const [baselinePath, currentPath] = paths;
  if (
    paths.length !== 2 ||
    !baselinePath ||
    !currentPath ||
    paths.some((argument) => argument.startsWith("--"))
  ) {
    console.error(usage);
    return 1;
  }
  if (baselinePath === "-" && currentPath === "-") {
    console.error("Only one input can read from stdin.");
    return 1;
  }

  try {
    const baseline = await readSummary(baselinePath, "Baseline");
    const current = await readSummary(currentPath, "Current");
    const outcomes = compareAcceptanceOutcomes(baseline, current);
    const checks = compareAcceptanceChecks(baseline, current);
    const result = {
      baseline: { ok: baseline.ok, suites: baseline.suites },
      current: { ok: current.ok, suites: current.suites },
      outcomes,
      checks,
    };
    console.log(
      jsonOutput
        ? JSON.stringify(result)
        : formatAcceptanceComparison(
            result.baseline,
            result.current,
            outcomes,
            checks,
          ),
    );
    if (requireCurrentPass && !current.ok) return 2;
    if (failOnRemoved && checks.some((check) => check.change === "removed"))
      return 2;
    if (
      failOnRegression &&
      (outcomes.overall.change === "regressed" ||
        Object.values(outcomes.suites).some(
          (suite) => suite.change === "regressed",
        ) ||
        checks.some((check) => check.change === "regressed"))
    )
      return 2;
    return 0;
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Comparison failed.",
    );
    return 1;
  }
}

if (import.meta.main) process.exitCode = await runCli(process.argv.slice(2));
