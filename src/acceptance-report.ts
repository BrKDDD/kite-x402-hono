import { readFile } from "node:fs/promises";
import { runLocalAcceptance } from "./local-acceptance.js";
import { runDeliveryAcceptance } from "./delivery-acceptance.js";

const names = {
  diagnostics: [
    "valid_configuration",
    "invalid_configuration_rejected",
    "service:/healthz",
    "service:/readyz",
    "service:/.well-known/x402",
    "wrong_network_rejected",
    "unpaid_challenge_matches",
    "wrong_amount_rejected",
    "wrong_recipient_rejected",
    "post_challenge_matches",
    "post_wrong_amount_rejected",
    "post_request_preserved",
    "no_payment_operations",
  ],
  delivery: [
    "unpaid",
    "invalid_payment",
    "success",
    "upstream_failure",
    "settlement_refused",
  ],
  retries: ["cached_success", "upstream_recovery", "refused_nonce"],
} as const;
const expectedDeliveryEvents = new Map<string, readonly string[]>([
  ["unpaid", []],
  ["invalid_payment", ["verify"]],
  ["success", ["verify", "upstream", "settle"]],
  ["upstream_failure", ["verify", "upstream"]],
  ["settlement_refused", ["verify", "upstream", "settle"]],
  ["cached_success", ["verify", "upstream", "settle"]],
  ["upstream_recovery", ["verify", "upstream", "verify", "upstream", "settle"]],
  ["refused_nonce", ["verify", "upstream", "settle"]],
]);
const expectedDeliveryStatuses = new Map<string, number>([
  ["unpaid", 402],
  ["invalid_payment", 402],
  ["success", 200],
  ["upstream_failure", 503],
  ["settlement_refused", 402],
]);
const expectedRetryStatuses = new Map<string, readonly number[]>([
  ["cached_success", [200, 200]],
  ["upstream_recovery", [503, 200, 200]],
  ["refused_nonce", [402, 402]],
]);
const checkReasons = [
  "passed",
  "missing",
  "duplicate",
  "invalid_result",
  "assertion_failed",
] as const;
export type AcceptanceCheckReason = (typeof checkReasons)[number];
export interface AcceptanceEvidence {
  schemaVersion: 2;
  scope: "local-simulation-only";
  ok: boolean;
  checks: {
    suite: keyof typeof names;
    name: string;
    ok: boolean;
    reason: AcceptanceCheckReason;
  }[];
  suites: { diagnostics: boolean; delivery: boolean };
}
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const knownSuite = (value: unknown): value is keyof typeof names =>
  value === "diagnostics" || value === "delivery" || value === "retries";
const knownCheckName = (suite: keyof typeof names, name: string): boolean =>
  (names[suite] as readonly string[]).includes(name);
const checkKey = (suite: keyof typeof names, name: string): string =>
  `${suite}:${name}`;

function matchesDeliveryEvents(name: string, events: unknown): boolean {
  // Older saved assertions may omit the trace.
  const expected = expectedDeliveryEvents.get(name);
  if (events === undefined || expected === undefined) return true;
  return (
    Array.isArray(events) &&
    events.length === expected.length &&
    expected.every((event, index) => events[index] === event)
  );
}

function matchesDeliveryStatus(name: string, status: unknown): boolean {
  // Older saved assertions may omit the response status.
  const expected = expectedDeliveryStatuses.get(name);
  if (status === undefined || expected === undefined) return true;
  return typeof status === "number" && status === expected;
}

function matchesRetryStatuses(name: string, statuses: unknown): boolean {
  // Older saved assertions may omit the status sequence.
  const expected = expectedRetryStatuses.get(name);
  if (statuses === undefined || expected === undefined) return true;
  return (
    Array.isArray(statuses) &&
    statuses.length === expected.length &&
    expected.every((status, index) => statuses[index] === status)
  );
}

function parseArchivedJson(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

export function parseAcceptanceEvidence(text: string): AcceptanceEvidence {
  let summary: unknown;
  try {
    summary = parseArchivedJson(text);
  } catch {
    throw new Error("Acceptance summary contains invalid JSON.");
  }
  if (!object(summary)) {
    throw new Error("Acceptance summary must be a JSON object.");
  }
  const { schemaVersion, scope, ok, suites, checks } = summary;
  if (schemaVersion !== 2) {
    throw new Error("Acceptance summary requires schemaVersion 2.");
  }
  if (scope !== "local-simulation-only") {
    throw new Error("Acceptance summary requires local-simulation-only scope.");
  }
  if (typeof ok !== "boolean") {
    throw new Error("Acceptance summary requires a boolean ok field.");
  }
  if (
    !object(suites) ||
    typeof suites.diagnostics !== "boolean" ||
    typeof suites.delivery !== "boolean"
  ) {
    throw new Error(
      "Acceptance summary requires boolean diagnostics and delivery suite results.",
    );
  }
  if (!Array.isArray(checks)) {
    throw new Error("Acceptance summary requires a checks array.");
  }
  const parsedChecks = checks.map((check: unknown, index) => {
    if (!object(check)) {
      throw new Error(`Acceptance summary checks[${index}] must be an object.`);
    }
    const { suite, name, ok, reason } = check;
    const knownReason = checkReasons.find((value) => value === reason);
    if (
      !knownSuite(suite) ||
      typeof name !== "string" ||
      !name.trim() ||
      typeof ok !== "boolean" ||
      !knownReason
    ) {
      throw new Error(
        `Acceptance summary checks[${index}] requires a known suite, nonempty name, boolean ok and known reason.`,
      );
    }
    if (!knownCheckName(suite, name)) {
      throw new Error(
        `Acceptance summary checks[${index}] requires a known name for its suite.`,
      );
    }
    if ((reason === "passed") !== ok) {
      throw new Error(
        `Acceptance summary checks[${index}] ok must match its reason.`,
      );
    }
    return { suite, name, ok, reason: knownReason };
  });
  const seen = new Set<string>();
  for (const check of parsedChecks) {
    const key = checkKey(check.suite, check.name);
    if (seen.has(key)) {
      throw new Error(
        "Acceptance summary requires every known check exactly once.",
      );
    }
    seen.add(key);
  }
  const expected = (Object.keys(names) as (keyof typeof names)[]).flatMap(
    (suite) =>
      (names[suite] as readonly string[]).map((name) => checkKey(suite, name)),
  );
  if (seen.size !== expected.length || expected.some((key) => !seen.has(key))) {
    throw new Error(
      "Acceptance summary requires every known check exactly once.",
    );
  }
  // A suite may fail for non-check reasons (scope, cleanup, payment calls),
  // so all-checks-pass cannot imply PASS. The reverse must always hold.
  if (
    (suites.diagnostics &&
      parsedChecks.some(
        (check) => check.suite === "diagnostics" && !check.ok,
      )) ||
    (suites.delivery &&
      parsedChecks.some(
        (check) => check.suite !== "diagnostics" && !check.ok,
      )) ||
    (ok && !(suites.diagnostics && suites.delivery))
  ) {
    throw new Error(
      "Acceptance summary ok and suites must match its check results.",
    );
  }
  return {
    schemaVersion,
    scope,
    ok,
    suites: { diagnostics: suites.diagnostics, delivery: suites.delivery },
    checks: parsedChecks,
  };
}
/** Project only known check identifiers and strict booleans. Never copy raw data.
 * Summarizes assertions, not an authenticated proof of execution.
 */
export function summarizeAcceptance(
  local: unknown,
  delivery: unknown,
): AcceptanceEvidence {
  const l = object(local) ? local : {};
  const d = object(delivery) ? delivery : {};
  const project = (suite: keyof typeof names, input: unknown) =>
    names[suite].map((name) => {
      const matching = Array.isArray(input)
        ? input.filter((item) => object(item) && item.name === name)
        : [];
      const assertion = matching.length === 1 ? matching[0] : undefined;
      const result = assertion?.ok;
      const invalidTrace =
        result === true && !matchesDeliveryEvents(name, assertion?.events);
      const invalidDeliveryStatus =
        result === true &&
        suite === "delivery" &&
        !matchesDeliveryStatus(name, assertion?.status);
      const invalidStatuses =
        result === true &&
        suite === "retries" &&
        !matchesRetryStatuses(name, assertion?.statuses);
      const reason: AcceptanceCheckReason =
        matching.length === 0
          ? "missing"
          : matching.length > 1
            ? "duplicate"
            : typeof result !== "boolean" ||
                invalidTrace ||
                invalidDeliveryStatus ||
                invalidStatuses
              ? "invalid_result"
              : result
                ? "passed"
                : "assertion_failed";
      return {
        reason,
        suite,
        name,
        ok: reason === "passed",
      };
    });
  const checks = [
    ...project("diagnostics", l.checks),
    ...project("delivery", d.scenarios),
    ...project("retries", d.retries),
  ];
  const calls = object(l.paymentCalls) ? l.paymentCalls : {};
  const counts = [calls.verify, calls.upstream, calls.settle];
  const noPaymentOperations = counts.every((count) => count === 0);
  const isolation = checks.find(
    (check) =>
      check.suite === "diagnostics" && check.name === "no_payment_operations",
  );
  if (isolation?.ok && !noPaymentOperations) {
    isolation.ok = false;
    isolation.reason = counts.every(
      (count) =>
        typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    )
      ? "assertion_failed"
      : "invalid_result";
  }
  const cleanupFailures = d.cleanupFailures;
  const suites = {
    diagnostics:
      l.ok === true &&
      l.scope === "local-simulation-only" &&
      noPaymentOperations &&
      checks.filter((c) => c.suite === "diagnostics").every((c) => c.ok) &&
      Array.isArray(l.checks) &&
      l.checks.length === names.diagnostics.length,
    delivery:
      d.ok === true &&
      d.scope === "simulated-delivery-only" &&
      (cleanupFailures === undefined ||
        (Array.isArray(cleanupFailures) && cleanupFailures.length === 0)) &&
      checks.filter((c) => c.suite !== "diagnostics").every((c) => c.ok) &&
      Array.isArray(d.scenarios) &&
      d.scenarios.length === names.delivery.length &&
      Array.isArray(d.retries) &&
      d.retries.length === names.retries.length,
  };
  return {
    schemaVersion: 2,
    scope: "local-simulation-only",
    ok: suites.diagnostics && suites.delivery,
    suites,
    checks,
  };
}

export function formatAcceptanceEvidence(report: AcceptanceEvidence): string {
  // Verdict, suite and check lines must use one observation of each field.
  const { ok, suites, checks } = report;
  return [
    "# Local simulated acceptance",
    "",
    `Result: ${ok ? "PASS" : "FAIL"}`,
    "",
    "Simulation only. No real cryptographic verification or on-chain transaction evidence.",
    "Nonce retry checks require the explicit in-memory guard; restart/distributed guarantees are not tested.",
    "",
    `Diagnostics suite: ${suites.diagnostics ? "PASS" : "FAIL"}`,
    `Delivery suite: ${suites.delivery ? "PASS" : "FAIL"}`,
    "",
    "| Suite | Check | Result | Reason |",
    "| --- | --- | --- | --- |",
    ...checks.map(
      (c) =>
        `| ${c.suite} | ${c.name} | ${c.ok ? "PASS" : "FAIL"} | ${c.reason} |`,
    ),
    "",
    ...(!ok
      ? [
          "Troubleshooting: rerun the failed suite with acceptance:local or acceptance:delivery.",
          "missing/duplicate/invalid_result: rebuild from a clean checkout and check runner/report compatibility.",
          "assertion_failed: inspect the named scenario in the detailed suite report; do not retry real payments blindly.",
          "If all checks pass but a suite fails, inspect its scope, overall result, cleanup and diagnostic payment-call counts.",
          "See docs/acceptance-troubleshooting.md. Share sanitized reports, not environment files or credentials.",
          "",
        ]
      : []),
    "This report summarizes local assertions; it is not signed proof or a registry release confirmation.",
    "",
  ].join("\n");
}

export async function runAcceptanceReport(): Promise<AcceptanceEvidence> {
  // Run both suites even when one rejects; reports omit exception details.
  const results = await Promise.allSettled([
    runLocalAcceptance(),
    runDeliveryAcceptance(),
  ]);
  return summarizeAcceptance(
    results[0].status === "fulfilled" ? results[0].value : undefined,
    results[1].status === "fulfilled" ? results[1].value : undefined,
  );
}

async function readSavedReport(path: string, suite: "Local" | "Delivery") {
  try {
    // Leave the BOM for parseArchivedJson to remove exactly once.
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const bytes =
      path === "-" ? await Bun.stdin.arrayBuffer() : await readFile(path);
    return parseArchivedJson(decoder.decode(bytes));
  } catch {
    throw new Error(
      `${suite} acceptance report could not be read as UTF-8 JSON.`,
    );
  }
}

async function runCli(args: string[]): Promise<number> {
  const usage =
    "Usage: bun dist/acceptance-report.js [--json | --help | -h]\n       bun dist/acceptance-report.js --from-reports LOCAL_JSON DELIVERY_JSON [--json]";
  const shortHelp = args.length === 1 && args[0] === "-h";
  const options = args.filter((arg) => arg !== "--json");
  const fromReports = options[0] === "--from-reports";
  if (
    fromReports
      ? options.length !== 3 ||
        options.slice(1).some((path) => !path || path.startsWith("--"))
      : !shortHelp && options.some((arg) => arg !== "--help")
  ) {
    console.error(usage);
    return 1;
  }
  if (shortHelp || args.includes("--help")) {
    console.log(
      `${usage}\nCombine the local and delivery suites into a shareable Markdown summary.\n--from-reports  Summarize saved suite results without running the simulations again. Use - for one input read from stdin.\n--json  Print the summary as JSON instead.\n-h, --help  Print this help and exit.`,
    );
    return 0;
  }
  let report: AcceptanceEvidence;
  if (fromReports) {
    if (options[1] === "-" && options[2] === "-") {
      console.error("Only one input can read from stdin.");
      return 1;
    }
    try {
      const local = await readSavedReport(options[1]!, "Local");
      const delivery = await readSavedReport(options[2]!, "Delivery");
      report = summarizeAcceptance(local, delivery);
    } catch (error) {
      console.error(
        error instanceof Error
          ? error.message
          : "Invalid saved acceptance report.",
      );
      return 1;
    }
  } else {
    report = await runAcceptanceReport();
  }
  console.log(
    args.includes("--json")
      ? JSON.stringify(report)
      : formatAcceptanceEvidence(report),
  );
  return report.ok ? 0 : 1;
}

if (import.meta.main) process.exitCode = await runCli(process.argv.slice(2));
