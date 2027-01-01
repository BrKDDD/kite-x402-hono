# Changelog

## 0.9.0

- Update Hono and lock viem to 2.58.19, which uses ws 8.23.4 without an override. Fail CI on high or critical findings in the default npm installation.
- Verify failed delivery receipts in simulated acceptance and index RPC circuit outcomes by URL.
- Reject malformed Unicode response content, invalid compression media types and raw backslashes in payment challenge paths.
- Expose numeric latency counts to strict TypeScript consumers. Compile and run a clean consumer against the packed declarations and both Kite networks' price conversions.
- Reject non-string EVM addresses and idempotency keys, malformed CORS allowlists and malformed HTTP(S) challenge targets.
- Add `--fail-on-removed` to acceptance comparisons so CI can catch missing checks even when the remaining checks pass.
- Read service probe statuses once, reuse active sliding windows and reject invalid client identifiers in rate limiters and tiered fees.
- Reject array filters in settlement queries to avoid returning unrelated receipts.
- Verify piped diagnostic and delivery reports against the installed package, including invalid UTF-8 and unexpected settlement activity.
- Reject credentials in simulated unpaid GET checks and read challenge status once. Speed up full authorization cache writes and priority queue insertion.
- Read verification fields once before nonce reservation, including class getters and non-enumerable fields returned by custom facilitators.
- Check that successful delivery retries disable caching and that service probes issue one GET per path. Reject non-array RPC endpoint lists and invalid cached response bodies.
- Add optional `--check-price-consistency` to service probes, accept one archived input from stdin and verify recorded delivery statuses and payment isolation.
- Allow cancellation while waiting in the traffic queue. Denied rate-limit retries no longer delay token refill. Edge throttling rejects blank client identifiers.
- Treat late payment challenge responses and errors as timeouts even when synchronous work delays the timer callback. A cancellation already observed by the checker retains its original result.
- Configure unpaid service and payment challenge diagnostics with `--timeout-ms` (1–300000 ms). Probes request fresh responses, and challenge URLs reject empty fragment delimiters.
- Warn during configuration preflight if a custom upstream authentication header has no replacement value. Repeated shutdown signals no longer interrupt a graceful drain.
- Preserve valid upstream Content-Length on unencoded HEAD responses where permitted. Reclaim expired queue entries before rejecting new work and keep response cache entries live through their exact deadline.
- Validate recorded retry status sequences and delivery events, escape control characters in terminal comparisons, and archive source and installed package acceptance evidence in CI.
- Reject malformed settlement identifiers and invalid cache TTL overrides. Session secrets must be well-formed Unicode. Nonce guard clocks must stay within the safe numeric range through expiration.

## 0.8.0

- Compare archived acceptance summaries in text or JSON. Use `--fail-on-regression` to detect new failures or `--require-current-pass` to block persistent failures as well.

- Add gateway CLI version reporting and `--fail-on-warning` for offline configuration checks. Return `Retry-After: 60` on maintenance readiness responses.

- Redact probe transport errors, validate receipt metadata before storage and release in-flight nonce reservations when a pre-settlement commit fails.

- Add three POST-only HTTP diagnostic acceptance checks; summary schema 2 requires all 21 checks and rejects old inputs missing POST evidence.

- Add explicit challenge CLI POST and bounded UTF-8 JSON file input with redacted errors and subprocess integration tests.

- Extend the challenge checker library with explicit POST and optional validated JSON text (16 KiB UTF-8), preserving GET defaults and redacted reports.

- Add fixed acceptance check reason codes and failure-only troubleshooting guidance, with a bilingual reproduction and sharing runbook.

- Add shareable Markdown/JSON acceptance summaries with a versioned allowlist projection, strict complete-check aggregation and CI artifacts.

- Extend simulated delivery acceptance with cached paid retries, upstream failure recovery and refused-nonce reuse checks under an explicit nonce guard; report per-scenario cumulative retry traces.

- Add standalone simulated delivery acceptance for unpaid/rejected/successful requests, upstream failures and settlement refusal, with HTTP outcomes, ordered call traces and CI evidence.

- Add repeatable local simulated acceptance combining configuration, service and unpaid challenge diagnostics, negative policy assertions, ephemeral server cleanup and CI JSON evidence.

- Make challenge deadlines independent of injected fetch abort support; add caller cancellation with redacted `cancelled` reports, late-response cleanup and listener removal.

- Add `checkPaymentChallenge()` and `--check-challenge` to inspect unpaid x402 v2 offers against an explicit Kite network, atomic amount and recipient policy, with bounded parsing and per-alternative diagnostics.

- Add `--probe-service ORIGIN --network NETWORK [--json]` and `probeService()` for bounded, credential-free gateway health, readiness and Kite discovery checks. Distinguish configuration mismatches and readiness failures without performing payments.

- Add offline `--check-config [--json]` diagnostics using startup validation, aggregated field errors, redacted output and deployment warnings. No server or payment calls are started.
- Fix `PaymentNonceReplayGuard.commit()` dropping a settled nonce at the entry
  cap: records that lapsed between acquisition and settlement could occupy the cap
  and make a consumed nonce report `AVAILABLE` afterwards. Both `commit()` and
  `acquire()` now reclaim expired records before acting on an entry count.
- Bound the cost of nonce replay protection: expired records are swept at most
  once per `sweepIntervalMs` (default 1000 ms) instead of on every acquisition.
  Measured 113.7 µs → 0.5 µs per `reserve()` with 10,000 retained nonces. Replay
  decisions are unchanged; `sweepIntervalMs: 0` preserves the previous behaviour
  and `sweepCount` exposes the number of scheduled sweeps. See
  docs/nonce-guard-sweep.md.

## 0.7.0

- Review PRs #63–#64: export validated, copy-isolated LRU receipt storage and an opt-in CORS allowlist with full-origin matching and strict preflight checks. Ordinary OPTIONS still reaches payment handling.

## 0.6.0

- Review PR #62: export a structured JSON error handler for explicit `app.onError` registration, with validated request IDs, generic no-store 500 responses, optional server-only stacks, and isolated logging failures.

## 0.5.0

- Integrate reviewed PRs #52–#61, including fee snapshot isolation, atomic response cache updates, and per-network settlement reconciliation.
- Export optional readiness snapshots, origin validators, bounded JWT revocations, settlement notifications, trusted-identity sliding-window middleware, and HMAC verification.
- Repair mutable snapshots, stateful origin regex matching, unbounded revocations, unsafe event amounts, spoofable limiter keys, and unsigned webhook timestamps. See docs/pr-review-2026-11-06.md for API contracts and integration limits.

## 0.4.0

- Integrate and review community PRs #22, #24, #28–#29, #31, #33–#51.
- Isolate paid idempotent retries; keep active reservations and nonce leases owner-bound; default to socket IP identity and validate IPv6 firewall rules.
- Repair optional component authentication, cache privacy/bounds, receipt retention/indexing, probe cleanup/coalescing, queue timers and policy enforcement. Export optional library utilities without automatically enabling them.
- Upgrade official x402 SDK packages to 2.29.0 and Hono to 4.13.16; retain paid ordinary OPTIONS explicitly after SDK route-matching changes.
- Add independent cryptographic and security regression coverage. See docs/pr-review-2026-11-04.md for component limits.

## 0.3.3

- Implement graceful CLI shutdown on `SIGINT`/`SIGTERM` with active request draining (`server.stop(false)`) and configurable `SHUTDOWN_TIMEOUT_MS`.
- Add configuration validation and unit tests for `SHUTDOWN_TIMEOUT_MS` (range 1–60000 ms, default 10000 ms).
- Update documentation and environment example with graceful shutdown details.

- Add standard Kubernetes `GET /livez` liveness probe endpoint returning `200 {"ok":true,"status":"alive"}` with `Cache-Control: no-store` independent of external network or facilitator status.
- Add `X-Response-Time` performance timing header across all responses measuring wrapper execution latency.
- Expose `X-Response-Time` in CORS headers (`Access-Control-Expose-Headers`) for web dApps and browser clients.
- Add unit tests verifying `/livez`, timing header formatting, and CORS exposure.

- Preserve configured CORS headers on settlement refusals and facilitator errors
  so allowed browser clients can inspect failure responses and payment receipts.

## 0.3.2

- Forward conditional 304 responses through settlement while refusing other 3xx statuses.
- Add facilitator readiness, response request IDs and early declared-body size checks.
- Add operational metrics endpoint `GET /stats` providing uptime, active concurrency utilization, and payment challenge/success counters without contacting the facilitator.
- Validate readiness protocol/version and CORS configuration; preserve paid OPTIONS handling.
- Add configurable CORS support via `CORS_ORIGIN` (`*` or specific HTTP(S) origin) to allow browser dApps, Web3 extensions, and Kite AI web agents to interact with paid endpoints.
- Allow preflight `OPTIONS` requests to receive `204 No Content` with appropriate `Access-Control-Allow-*` headers without requiring payments.
- Expose essential x402 payment headers (`Payment-Required`, `Payment-Response`, `Retry-After`) to cross-origin browser clients.
- Add comprehensive CORS integration tests covering preflight, 402 challenges, paid responses, origin filtering, and configuration validation.
- Add automated tests in `tests/stats.test.ts` verifying metrics reporting, challenge recording, and zero-facilitator dependency.
- Update English and Chinese documentation and `.env.example`.

## 0.3.1

- Make rejected-body and redirect stream cleanup non-blocking so stalled producer
  cancellation cannot retain a request slot. Preserve original errors when cleanup fails.
- Cancel unfinished reads, including already-aborted requests, and release reader locks.
- Add nine regression tests for stalled/rejected cleanup, capacity recovery, aborts
  and byte-preserving successful reads.

## 0.3.0

- Add `FACILITATOR_TIMEOUT_MS` (default 90000, range 1–300000) and validate
  environment and programmatic configuration while preserving older Config objects.
- Apply the official SDK HTTP abort mechanism to facilitator capability discovery,
  payment verification and settlement, including response headers and bodies.
- Add seven real HTTP timeout tests covering failure responses, concurrency-slot
  recovery, health availability and absence of automatic payment retries.
- Update English/Chinese documentation, CLI help and the environment example.

The timeout applies per HTTP attempt; SDK initialization backoff may extend the
whole request. Custom facilitator clients manage their own deadlines. Settlement
timeout leaves the payment outcome unknown and does not guarantee no charge.

## 0.2.0

- Bound the complete payment lifecycle with `MAX_CONCURRENT_REQUESTS` (default
  64). Excess requests receive a non-cacheable 503 `service_busy` and Retry-After
  before payment verification. Slots remain held until settlement completes.
- Release slots on success and failure; keep health checks independent.
- Add deterministic concurrency, settlement, initialization and recovery tests.
- Include Chinese documentation and updated configuration/CLI guidance.
- Make the CI package installation check follow the package version automatically.

This release adds a default concurrency cap. Operators needing a different limit
can set a value from 1 to 10000. The limit is per app instance, not distributed;
it does not implement payment deduplication or automatic payment retries.

## 0.1.0

- Initial Kite mainnet/testnet Bun/Hono x402 proxy, payment lifecycle tests,
  bounded bodies, credential filtering and installable npm package.
