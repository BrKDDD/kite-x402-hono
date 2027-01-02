# Kite x402 Hono

中文文档：[README.zh-CN.md](README.zh-CN.md)

[![CI](https://github.com/BrKDDD/kite-x402-hono/actions/workflows/ci.yml/badge.svg)](https://github.com/BrKDDD/kite-x402-hono/actions/workflows/ci.yml)

A Bun/Hono reverse-proxy template for paid HTTP APIs on Kite. It complements
the [official Express and Go templates](https://github.com/gokite-ai/kite-x402-services)
with the same environment variables and `/v1/*` contract, using the official
`@x402/hono` middleware rather than implementing payment verification itself.

Independent community project. Apache-2.0; upstream attribution is in NOTICE.

## Quick start from source

Requires Bun 1.3 or later and Node.js 22 or later for npm/build tooling.
CI is pinned to Bun 1.4.2.

```sh
git clone https://github.com/BrKDDD/kite-x402-hono.git
cd kite-x402-hono
npm ci
cp .env.example .env
# Replace PAY_TO in .env with your own receiving wallet.
bun run example
```

The example listens on loopback port 8081 by default. If it is busy, start it
with `EXAMPLE_UPSTREAM_PORT=8082 bun run example` and set `UPSTREAM_URL=http://127.0.0.1:8082`
in `.env`. For an automatically assigned port, use `EXAMPLE_UPSTREAM_PORT=0` and
copy the URL the example prints into `UPSTREAM_URL`.
Run `bun run example --help` to see the available port settings. Send `GET /healthz` directly to the example's loopback URL to check availability.
Use `GET /fail` or `POST /fail` on the local example upstream to simulate a 503 response.
For a repeatable 429 response with `Retry-After: 5`, send GET or POST directly to the example's `/rate-limited` route.
Use `curl -N http://127.0.0.1:8081/events` against the example's port to inspect a finite UTF-8 event stream. This fixture provides two events for testing content type and body preservation.

In another terminal in the same directory:

```sh
bun run start
curl -i http://localhost:8080/healthz
curl -i http://localhost:8080/readyz
curl -i http://localhost:8080/.well-known/x402
curl -i http://localhost:8080/stats
curl -i 'http://localhost:8080/v1/echo?message=hello'
```

`/healthz` returns 200 without contacting a facilitator. `/.well-known/x402` exposes
unmetered capability and pricing discovery (Kite network, token address, decimals,
atomic price, and receiver wallet) for autonomous AI agents. `/readyz` actually
calls the facilitator's `/supported` endpoint and returns 200 only when the
configured Kite network is offered with x402 v2 and the exact scheme, so orchestrators can distinguish
"process up" from "supported payment protocol". This does not prove that
the upstream is ready or that a payment will settle. `/stats` returns
operational telemetry (uptime, active capacity utilization, total received
requests, challenge counts, and success counts) with `Cache-Control: no-store`
without touching the facilitator. `/v1/echo` returns
402 with an x402 v2 `PAYMENT-REQUIRED` header when the configured facilitator
is reachable and supports the selected network. A facilitator outage returns
503 instead; the upstream is never called without verified payment.

The example is a local echo API, not a deployed service or paid-call receipt.
Bun reads `.env` automatically; the library's `loadConfig()` only reads the
environment supplied to it.

## Package use

Install from [npm](https://www.npmjs.com/package/kite-x402-hono):

```sh
npm install kite-x402-hono
bunx kite-x402-hono --help
# Set PAY_TO and UPSTREAM_URL, or provide a local .env, before starting.
bunx kite-x402-hono
```

Versions that support `--version` can report their installed package version
without starting the gateway: `bunx kite-x402-hono --version`.

Library API:

```ts
import { createApp, loadConfig } from "kite-x402-hono";

const config = loadConfig();
const app = createApp(config);
Bun.serve({ port: config.port, fetch: app.fetch });
```

`createApp(config, { facilitator, fetchUpstream })` also allows dependency
injection for tests. Never use a simulated facilitator in a production service.

## Configuration

| Variable                  | Default                              | Meaning                                                                         |
| ------------------------- | ------------------------------------ | ------------------------------------------------------------------------------- |
| `PAY_TO`                  | Required                             | Nonzero EVM receiving address                                                   |
| `UPSTREAM_URL`            | Required                             | Fixed HTTP(S) origin, with no path, credentials or query                        |
| `KITE_NETWORK`            | `mainnet`                            | `mainnet` or `testnet`                                                          |
| `PRICE_USD`               | `0.001`                              | Positive decimal, at most 6 fractional digits; optional `$` prefix              |
| `FACILITATOR_URL`         | `https://facilitator.pieverse.io/v2` | Keep the `/v2` suffix                                                           |
| `UPSTREAM_AUTH_HEADER`    | `Authorization`                      | Upstream credential header name                                                 |
| `UPSTREAM_AUTH_VALUE`     | Empty                                | Server-side credential; replaces buyer-supplied values                          |
| `SERVICE_DESCRIPTION`     | Kite paid API description            | Included in the payment challenge                                               |
| `PORT`                    | `8080`                               | Wrapper port                                                                    |
| `UPSTREAM_TIMEOUT_MS`     | `10000`                              | Timeout for reading the request body, then separately for upstream headers/body |
| `MAX_BODY_BYTES`          | `1048576`                            | Request and response byte limit; maximum 16 MiB                                 |
| `MAX_CONCURRENT_REQUESTS` | `64`                                 | Concurrency admission limit for `/v1/*` requests (1 to 10000)                   |
| `FACILITATOR_TIMEOUT_MS`  | `90000`                              | Timeout in ms for facilitator network requests (1 to 300000)                    |
| `CORS_ORIGIN`             | Unset                                | Allowed origin for CORS (`*` or HTTP(S) origin); enables browser dApp clients   |
| `SHUTDOWN_TIMEOUT_MS`     | `10000`                              | Timeout in ms to drain active in-flight requests on SIGINT/SIGTERM (1 to 60000) |

| `MAINTENANCE_MODE` | `false` | Drain switch (`true` or `1`); `/readyz` & `/v1/*` return 503 with Retry-After |
| `LOG_FORMAT` | `json` | Access log output format (`json` or `dev`) |
| `LOG_ENABLED` | `true` | Enable structured request logging (`true` or `false`) |

Set a nonempty [`NO_COLOR`](https://no-color.org/) value (for example, `NO_COLOR=1`)
to write development access logs without ANSI colors. JSON logs are unchanged.

HTTPS is required for upstream/facilitator URLs except localhost development.
The example `.env` explicitly selects testnet; the compatibility default remains
mainnet. This wrapper requires no wallet private key.

| Network | CAIP-2        | Token  | Decimals | EIP-712 domain                        |
| ------- | ------------- | ------ | -------- | ------------------------------------- |
| Mainnet | `eip155:2366` | USDC.e | 6        | `Bridged USDC (Kite AI)`, version `2` |
| Testnet | `eip155:2368` | pieUSD | 18       | `pieUSD`, version `1`                 |

Token addresses are pinned in `src/networks.ts` from official Kite template
revision `893a27509648b660bbba626b0da59619a94f04ab`. Price conversion uses
integer arithmetic, including for testnet's 18 decimals.

## Payment and proxy contract

1. No payment or invalid payment: return 402; do not call the upstream.
2. Verified payment: strip `/v1`, preserve the query/method/body, inject the
   configured upstream credential, and call the fixed upstream origin.
3. Upstream 2xx or conditional 304: buffer the bounded response, then ask the facilitator to settle.
4. Successful settlement: return the upstream response and `PAYMENT-RESPONSE`.
5. Upstream 4xx/5xx, timeout, oversized body or connection failure: do not settle.
6. Settlement refusal: return the SDK failure response, withholding protected data.

Compatibility notes:

- `/v1/echo` maps to upstream `/echo`. `/v1/v1/forecast` maps to `/v1/forecast`.
- All HTTP methods under `/v1/*` are paid; the selected upstream must support them.
- Unlike the reference template's general below-400 rule, this template **refuses
  upstream redirects** with 502, without settlement, so credentials cannot follow
  redirects to a different host. Use the final upstream origin directly.
  Conditional `304 Not Modified` answers are not redirects and are forwarded, so
  client-side `If-None-Match` / `If-Modified-Since` still works.
- Payment headers, client authorization/cookies, proxy headers and hop-by-hop
  headers are removed. Upstream authentication response headers and cookies are
  also stripped. The upstream is trusted: do not select one that echoes secrets
  into response bodies or unrelated headers.
- Response buffering is deliberate. Streaming/SSE, WebSocket and unbounded
  downloads are outside this template's scope.
- Requests whose valid `Content-Length` already exceeds `MAX_BODY_BYTES` are
  rejected before facilitator verification. Streaming, chunked and incorrectly
  declared bodies are still enforced while the proxy reads them.
- `HEAD` responses preserve a valid upstream `Content-Length` because there is no
  buffered body to measure, except for 204/205 responses or when the gateway
  strips a declared `Content-Encoding`. Other response lengths follow the
  buffered body bytes.
- Stalled or aborted request body uploads are bounded by `UPSTREAM_TIMEOUT_MS`. If a
  client disconnects or stalls while streaming upload chunks, the body reader aborts
  promptly with `408 Request Timeout` (`{"error":"request_timeout_or_abort"}`) and cleans up
  stream locks and timer handles without contacting upstream.
- Waiting for upstream response headers is also bounded by `UPSTREAM_TIMEOUT_MS`,
  even when an injected transport ignores its abort signal. A pre-aborted paid
  request never calls the transport; after the gateway returns
  `504 {"error":"upstream_timeout_or_abort"}`, a late response body is cancelled
  on a best-effort basis and a late rejection is observed. If the caller aborts
  in the same JavaScript turn an upstream response becomes available, an already
  observed abort is still checked before forwarding a bodyless success response.
  A timeout does not prove that an upstream side effect did not occur.
- Upstream actions happen before settlement. For non-idempotent POST operations,
  settlement failure does not undo the upstream action. Use an upstream with
  idempotency support; the wrapper does not provide exactly-once execution.
- A facilitator timeout may leave the on-chain settlement outcome unknown. An
  error response is not proof of no charge. Reconcile before retrying a payment.
- `/healthz` and `/livez` provide lightweight process liveness checks without
  contacting backends or consuming concurrency slots. Both send
  `Cache-Control: no-store` so HTTP caches do not reuse a previous liveness result.
- `/readyz` checks downstream readiness: the wrapper process is up and the facilitator
  advertises the configured protocol and network. Each probe contacts the facilitator;
  use an appropriate probe interval. It snapshots the advertised capability list and
  each kind's fields once, so validation and matching share one observation. It does
  not verify upstream health or actual settlement.
- `/metrics` exposes internal diagnostics (uptime, total/active requests, HTTP status
  distribution counts, and process memory usage) without contacting backends.
- Every response carries an `X-Request-ID` header. Send your own `x-request-id`
  (letters, digits, `.`, `_`, `~`, `-`, up to 128 chars) and it is echoed back and
  forwarded upstream so agent, wrapper and upstream logs correlate; unsafe
  values are replaced with a minted UUID in the response and stripped upstream.
  IDs are caller-controlled correlation labels, not authentication or payment deduplication keys.
  Generated IDs label the wrapper response; they are not injected upstream.
- The CLI disables Bun's short idle timeout so it does not disconnect a client
  during settlement. SDK facilitator calls default to a configurable 90-second timeout;
  deploy behind a reverse proxy with suitable request deadlines and rate limits.
- Every response carries standard HTTP security headers (`X-Content-Type-Options: nosniff`,
  `X-Frame-Options: SAMEORIGIN`, `X-XSS-Protection: 0`, `Referrer-Policy: no-referrer`) to
  protect against MIME-sniffing, clickjacking, and XSS.
- Unmatched or unknown routes return structured JSON `404 {"error":"not_found"}` with
  `Cache-Control: no-store` rather than unformatted plaintext error responses.

Active nonce reservations remain held until their request finishes or settlement begins. The legacy `inFlightTtlMs` option is retained but does not evict active work. The middleware uses owner-bound reservations so an old request cannot release a replacement. If committing the reservation before settlement fails (for example, on a non-finite local clock), the request releases the lease for retry instead of leaving the nonce in-flight. Before reserving a nonce, the middleware snapshots the facilitator's verification result once (including `isValid` and the verified payer) and reads the authorization payload/authorization lookups once, so stateful getters cannot reserve a different identity or nonce than the verified payment or let the SDK admit a payment the wrapper rejected. Consumed retention remains process-local and time-limited; persistent or multi-process coordination belongs to the application.

The nonce guard clamps valid clock observations across reads and writes. A
backward wall-clock correction before settlement cannot start consumed retention
before a time the guard already observed, or revive an observed expired state.
`clear()` removes records while retaining this clock baseline. Exact-deadline
expiry, owner isolation, and finite fractional/negative test clocks remain
supported. Observations outside the safe numeric range (or whose deadline
addition would lose integer precision) are rejected before guard state changes,
so a huge finite clock cannot collapse a consumed deadline onto its own timestamp.
This is conservative wall-clock handling, not a trusted elapsed-time
source: forward jumps can still expire retention, and the guard neither replaces
on-chain nonce checks nor guarantees exactly-once upstream execution.

Reaching `maxEntries` reclaims lapsed records before the guard acts on the count,
so a settled nonce is recorded rather than dropped, and a payment whose only
obstacle is an unreclaimed slot is admitted. Expired records are swept at most once
per `sweepIntervalMs` (default 1000; `0` restores a sweep per acquisition) instead
of on every acquisition, so a payment does not pay for walking the whole map.
Replay decisions are unaffected: `check` and `acquire` read the target entry's own
expiry. See `docs/nonce-guard-sweep.md` for the measured cost and the eviction
contract.

## Verification

### Idempotent paid retries

Send an `Idempotency-Key` (1–128 letters, digits, `_`, `.`, `:`, `~`, or `-`)
with `PAYMENT-SIGNATURE` to cache a successfully settled 2xx response. Retries
must carry the same key and exact payment credential, HTTP method, URL (including
query), body bytes and forwarded headers. `X-Request-ID` may change for each
attempt. A matching retry returns the cached response and payment receipt with
`Idempotent-Replayed: true` without verification, another upstream call or another
settlement, including when an injected `PaymentNonceReplayGuard` is enabled.

Omit the header for an ordinary paid request without replay caching. A supplied
empty or whitespace-only key is invalid: it returns
`400 {"error":"invalid_idempotency_key"}` before payment verification, forwarding
or settlement.

A key alone cannot retrieve paid data: missing or invalid payment still returns 402. Different payment credentials have independent cache entries. Reusing the
same credential and key with different request content, or while the original
request is still running, returns `409 {"error":"idempotency_conflict"}`. Cache
indexes hash the credential and service configuration rather than storing raw
signatures as keys; injected shared caches are isolated across configurations.

The default in-memory cache expires completed responses after 10 minutes and is
bounded by 1,000 entries and 32 MiB of response bodies; entries may be evicted
earlier. Only successful settlements are cached. Process restarts, eviction,
expiration, upstream errors and failed or indeterminate settlements do not give
an exactly-once guarantee. Keep upstream idempotency and reconcile uncertain
charges before retrying. This changes the earlier behavior that allowed a user
key without the original payment credential to retrieve a cached result.

Run `bun test tests/idempotency-model.test.ts` for deterministic public-API
state-machine coverage. Nine seeded traces execute 18,432 actions against an
independent scan-based model, comparing expiry, admission, completion ordering,
fingerprints, byte budgets and caller-owned response data. The test uses explicit
per-call timestamps, without sleeps or global clock changes. It does not model
concurrent HTTP delivery or establish an exactly-once payment guarantee.

### Concurrency admission (added in 0.2.0)

`MAX_CONCURRENT_REQUESTS` defaults to 64 and accepts integers from 1 to 10000.
The limit is per `createApp()` instance, covering every `/v1/*` request from
facilitator initialization through verification, upstream handling and settlement.
Overflow returns `503 {"error":"service_busy"}`, `Retry-After: 1` and
`Cache-Control: no-store` before any payment verification or upstream call.
Requests are not queued. Slots are released on completion or failure; `/healthz`
and unrelated routes do not consume slots. Unpaid challenges also count.

This is a concurrency bound, not a distributed rate limiter, payment replay
defense or idempotency mechanism. Replicas have separate limits. Tune the value
for upstream capacity and response sizes; use edge rate limits for hostile traffic.
Do not treat every 503 as safe to retry: only this wrapper's `service_busy`
response denotes pre-payment rejection. Settlement errors still need reconciliation.

Firewall allow/block lists accept IPv4, IPv6 and CIDR rules. Compressed IPv6 and IPv4-mapped addresses are normalized by the platform IP parser on both sides. Invalid rules fail configuration; invalid client identities are denied when filtering is enabled. Client identities must be primitive strings: non-string values (including boxed strings, arrays and objects with a `trim` method) are treated as invalid identities without throwing, and exported rule matchers return `false` for non-string client or rule inputs. Block rules take priority over allow rules.

### Rate limiting (added in 0.3.3)

`RATE_LIMIT_RPS` and `RATE_LIMIT_BURST` provide built-in in-memory token-bucket request throttling:

- `RATE_LIMIT_RPS`: Allowed requests per second per client IP (optional; rate limiting is disabled when unset).
- `RATE_LIMIT_BURST`: Maximum burst capacity (defaults to `2 * RATE_LIMIT_RPS`).
- Evaluated responses include standard rate limit headers:
  - `X-RateLimit-Limit`: configured RPS limit.
  - `X-RateLimit-Remaining`: available token capacity.
  - `X-RateLimit-Reset`: seconds until bucket refill.
- Exceeding clients receive `429 {"error":"rate_limit_exceeded"}` with `Retry-After: <seconds>` and `Cache-Control: no-store` before payment verification or upstream proxying.
- `/healthz` health probes and browser `OPTIONS` preflights are always exempt from rate limiting.

The built-in limiter tracks at most 10,000 client buckets per app instance.
Requests trigger an idle-bucket sweep at most once per second. Only buckets
whose tokens have fully refilled are removed, preserving limits for active or
partially refilled clients while making room for new clients over time.

#### Optional edge limiter concurrency

`EdgeRateThrottler` accepts only nonblank primitive string client identifiers. `isAllowed()` rejects non-string, null, undefined, empty and whitespace-only identifiers before reading the clock or calling the backend, so JavaScript callers cannot collapse distinct values into the same backend counter key. It retains a per-client window high-water mark after a valid backend counter response. Overlapping calls additionally share their greatest observed window until the entire group settles. A clock rollback while an increment is still unresolved therefore uses the same active window key, rather than opening an earlier key with fresh quota. Different clients remain independent.

The temporary state is released when the last overlapping call settles, including backend errors and invalid counters. Failed new clients still release their capacity reservations; existing committed clients are never evicted to admit another identity. Admission, counter validation and remaining-quota calculations otherwise retain their behavior. The backend must still provide atomic increments and correct counter retention. These are local-instance window-selection guarantees, not proof of cross-worker clock agreement or a replacement for a shared backend policy. This optional helper is not installed by `createApp()` automatically.

Run `bun test tests/edge-pending-window.test.ts` for six deterministic regressions. They use an injected clock and an in-memory backend that atomically increments before deferring responses, covering first/tracked clients, overlapping windows, out-of-order completion, client isolation and failure cleanup. No real clock mutation, HTTP, wallet, signing or RPC is used.

### Facilitator deadlines (added in 0.3.0)

`FACILITATOR_TIMEOUT_MS` accepts integers from 1 to 300000, default 90000.
It configures the official SDK HTTP client's timeout for each `/supported`,
`/verify` and `/settle` attempt, including response-body consumption. This is
separate from `UPSTREAM_TIMEOUT_MS`; it is not a total request deadline. The SDK
may retry `/supported` on HTTP 429 with backoff, so initialization can take longer.
Custom injected facilitators own their own cancellation and timeout policy.

An initialization timeout returns 503 `facilitator_unavailable`. Verification
and settlement timeouts return SDK 502 errors. Verification timeout does not call
the upstream or settle. Settlement timeout withholds the protected response, but
the upstream already ran and the facilitator may have completed the charge.
There is no automatic retry of verification or settlement. Reconcile an unknown
settlement before retrying. Slots are released when requests finish, and health
checks remain available. Lowering the timeout increases indeterminate outcomes
for slow settlements; choose a deadline suitable for your deployment.

### Stream cleanup (fixed in 0.3.1)

Rejected oversized bodies, refused redirects and aborted reads request stream
cancellation without waiting for producer cleanup. A stalled or rejected cleanup
promise cannot hold a concurrency slot or replace the original HTTP error.
Readers release their locks on success and failure; successful bodies retain their
original bytes. Cleanup is best-effort: an injected stream producer still owns its
underlying resources. This does not cancel or undo payment settlement, and does
not add payment retries.

### CORS support (added in 0.3.2)

Configure `CORS_ORIGIN` with `*` or a specific origin (e.g. `https://agent.kite.ai`)
to enable web browsers, dApps, and AI agent frontends to make paid cross-origin calls:

- Preflight `OPTIONS` requests receive `204 No Content` with appropriate
  `Access-Control-Allow-*` headers without triggering payment middleware.
  Only OPTIONS with Origin and Access-Control-Request-Method is preflight;
  other OPTIONS requests still require payment. Upstream CORS headers are stripped
  so the wrapper controls origin policy. CORS is not server-side authentication.
- `402 Payment Required` challenge responses and successful responses expose
  `Payment-Required`, `Payment-Response`, `Retry-After`, `X-Request-ID`, `X-Response-Time`, allowing browser `fetch`
  clients to inspect payment requirements and payment settlement tokens.
  Settlement refusals and facilitator errors also retain these CORS headers, so
  allowed browser clients can read the actual failure response and any failure receipt.
- When `CORS_ORIGIN` is unset (the default), CORS middleware is omitted entirely
  with zero overhead and backwards-compatible behavior.

### Graceful shutdown (added in 0.3.3)

On receiving `SIGINT` or `SIGTERM` (e.g. during container restarts or deployments),
the CLI server immediately stops accepting new connections via `server.stop(false)`,
allowing in-flight paid requests and settlement handshakes to drain cleanly before
the process exits. If in-flight requests do not complete within `SHUTDOWN_TIMEOUT_MS`
(default 10000ms), connections are forcibly closed to prevent hanging deployments.

### Liveness probe and timing instrumentation (added in 0.3.3)

See [Kubernetes probes](docs/kubernetes-probes.md) for an example that maps startup, liveness, and readiness to the gateway's HTTP endpoints.

- `GET /livez`: Standard Kubernetes liveness probe that immediately returns `200 {"ok":true,"status":"alive"}` with `Cache-Control: no-store`. It requires zero network I/O and runs completely independently of facilitator availability, preventing container restart loops during transient facilitator downtime.
- `X-Response-Time`: Measures total end-to-end request duration through the wrapper (formatted as `${ms}ms`), allowing cloud monitoring tools and browser dApps (via CORS `Access-Control-Expose-Headers`) to distinguish wrapper processing latency from upstream execution and on-chain payment settlement.

### Commands

```sh
npm run typecheck
bun test --coverage
npm run build
npm audit --omit=dev --audit-level=high
npm pack
```

Tests exercise the real x402 Hono middleware. A deterministic fake facilitator
supplies verification/settlement results; a separate HTTP test runs the SDK
client against local `/v2/supported`, `/v2/verify`, `/v2/settle` endpoints and
proxies real HTTP requests. Fixtures are clearly labeled and are **not valid
signatures or evidence of on-chain payment**. CI publishes coverage, JUnit and
the installable package artifact, and tests installing that artifact separately.

For real paid acceptance, deploy a public HTTPS origin, replace PAY_TO, use a
Kite Passport sandbox session with testnet pieUSD, and retain the real response
and transaction hash. Follow the current Passport CLI documentation because its
commands evolve. No mainnet transaction is required for local development.

## Release and contribution

See [CONTRIBUTING.md](CONTRIBUTING.md) for local checks and
[docs/week-1.md](docs/week-1.md) for the bounty scope and evidence checklist.
AI tools assisted development; BrK reviews and owns the contribution. Original
wrapper/configuration/test work is distinguished from upstream SDK functionality.

### Operational endpoint scope

`/stats` and `/metrics` are public, process-local diagnostics and reset on restart. Restrict them at your ingress if traffic or memory data should be private. `successful` counts final 2xx responses after payment middleware completes.

On `/stats`, `capacity.active` counts the `/v1/*` requests currently holding a concurrency slot. `capacity.peak_active` is the highest such count since this app instance started. Check the peak after a burst to see how close admitted requests came to `capacity.limit`. Requests rejected at capacity contribute to `traffic.busy`.

Applications using the standalone `PrometheusMetricsExporter` can call
`observeLatency(milliseconds)` for each facilitator operation and expose
`toPrometheusString()` on their own scrape endpoint. To compute mean duration
in seconds over five minutes across all instances of a job, use:

```promql
sum by (job) (rate(x402_facilitator_duration_seconds_sum[5m]))
/
sum by (job) (rate(x402_facilitator_duration_seconds_count[5m]))
```

The optional `LatencyHistogram` also rejects any sample that would make its accumulated latency total non-finite, leaving existing counts, buckets and averages unchanged. Finite totals remain accepted.
The default histogram has finite bucket bounds through 2,500 ms. For a deployment with longer facilitator deadlines, supply increasing millisecond bounds such as `new LatencyHistogram([100, 500, 2500, 10000, 90000])`. A sample on a bound is placed in that bucket. Samples above the highest bound contribute to `overflowCount`.

`/.well-known/x402` is this wrapper's discovery format, not an official x402 discovery schema. Payment challenges remain authoritative. `MAINTENANCE_MODE` is read at startup; restart to change it. During maintenance, `/healthz` stays at 200 for liveness. `/readyz` and `/v1/*` return 503 with `Retry-After: 60` and `Cache-Control: no-store`. Use `/readyz` when deciding whether to route requests.

Access logs omit query strings, bodies and payment signatures. `clientIp` uses the same resolved identity as the firewall and rate limiter. JSON is recommended for production.

### Client IP and reverse proxies

Socket peer addresses are used by default (`TRUST_PROXY_HEADERS=false`). Direct clients cannot change their identity with forwarding headers. Enable `TRUST_PROXY_HEADERS=true` only behind an ingress that replaces inbound forwarding headers. Set `TRUSTED_PROXY_CIDRS` (comma-separated IPs or CIDRs) to restrict trusted peers; X-Forwarded-For is then read from right to left until the first untrusted hop. Without that list, the explicit legacy flag trusts forwarding claims and requires an isolated ingress. Missing or malformed claims fall back to the socket peer. Programmatic callers can provide `AppOptions.clientIp`; otherwise they must pass the socket peer as `c.env.clientIp`. Each resolution reads the observed peer once and uses that same validated value for trust decisions and the returned identity, so a getter-backed environment cannot present different peers to validation, the firewall, rate limiting or access logs.

Offline `--check-config` warns when a nonempty `TRUSTED_PROXY_CIDRS` list is configured but `TRUST_PROXY_HEADERS` is disabled or unset. The list alone does not enable forwarding-header trust. This warning does not change startup policy, enable forwarded headers or fail a valid configuration; review the ingress trust boundary before enabling it.

### Community component review

The next release includes optional library components and security corrections described in [the PR review report](docs/pr-review-2026-11-04.md). Utilities require explicit integration; adding a helper does not automatically enable dynamic prices, cached payment authorization, webhooks, sessions, distributed limiting or response compression. Forwarded client IP headers are disabled by default; configure trusted proxies explicitly when deploying behind an ingress.

The optional `ResponseCacheStore` shares finite, nondecreasing clock observations
across reads (including misses) and writes. Its `createdAt` and `expiresAt` values
use that observed clock baseline, which `clear()` retains while removing records.
Backward wall-clock corrections cannot revive responses already observed expired
or shorten a newly written TTL. Nonfinite readings are rejected; exact read
deadlines remain inclusive. `defaultTtlSeconds` and `maxEntries` are each read
once during construction, validated, and installed as the same values; a default
TTL whose millisecond value overflows is rejected at construction. This is local
retention bookkeeping, not a trusted elapsed-time source: unobserved corrections,
forward jumps and process restarts remain outside its guarantee. The default
proxy does not install this utility.

The optional `WebhookDispatcher` derives event ID/type headers from the exact
serialized envelope covered by its HMAC. It rejects malformed routing metadata
and event IDs that HTTP headers would alter or reject, before signing or delivery.
Custom serializers and mutable getters therefore cannot make routing headers
describe a different event from the signed body. The original body bytes, HMAC
algorithm, timeout validation and response cleanup policy are preserved. Receivers
must still authenticate the body before using its fields; notification failure
does not prove settlement failure or authorize another payment. This utility does
not add retries or install webhooks on the default proxy.

When preparation or delivery throws, `WebhookDispatcher.dispatch()` reads an
`Error` message once. If the thrown value cannot be inspected or has no usable
message, the result is `{ success: false, error: "Failed to dispatch webhook" }`.

The optional `verifyHmacSignature(payload, secret, signatureHex, timestampHeader?, maxToleranceMs?)` helper requires well-formed string parameters. Non-string or ill-formed UTF-16 payloads, secrets, signature hex and timestamp headers return the existing fixed invalid result instead of throwing or authenticating distinct strings that encode to the same UTF-8 bytes. Well-formed Unicode inputs, signed bytes and timestamp/signature rules remain unchanged.

The optional `shouldCompress(contentLength, mimeType)` helper only accepts a
finite numeric length of at least 1024 bytes and a string media type. Non-finite
or non-numeric lengths such as `NaN`, `Infinity`, `undefined`, numeric strings
and non-string MIME values return `false` instead of admitting the response or
throwing; valid threshold and media-type matching remain unchanged. It is a
predicate only and does not enable compression in the default proxy.

### Optional tiered-fee volume retention

`TieredFeeScheduler` keeps client volumes in monotonic update order. A successful
payment moves its client to the end, so later writes reclaim the expired prefix
and stop at the first live record instead of scanning all retained clients.
Reads do not renew retention. The strict `now - lastUpdatedMs > epochTtlMs`
boundary, 10,000-client capacity, discount arithmetic and owned snapshots remain
unchanged. This optional helper is not installed in the default gateway; local
microbenchmarks do not describe gateway or on-chain payment throughput.

Review and integration contracts for PRs #52–#61: [November review](docs/pr-review-2026-11-06.md). New utilities require explicit integration.

The optional `TrafficShaper` rejects queued work at or past its `queueTimeoutMs` deadline, even if the timer callback is delayed. The timeout applies only while waiting for a slot. Set it to `0` to disable it.
Pass an `AbortSignal` as the third argument to `schedule(task, priority, signal)` to remove a cancelled caller's pending task and free its queue slot. A task that has already started owns its running cancellation policy.

The optional `PrometheusMetricsExporter.incPaymentSettled` method requires a nonnegative `bigint` amount for both successful and failed settlements. Invalid amounts throw before any metric changes.

### Optional rate limiter response compatibility

Both `adaptiveRateLimiter()` and `createRateLimiterMiddleware()` preserve downstream responses with read-only headers, including Node's native `fetch()` and `Response.redirect()` results. They apply the current request's rate-limit headers through Hono after the handler returns, preserving its status, body and unrelated headers. Exhausted clients still receive `429` before the handler runs; quota, identity extraction and refill policies are unchanged.

Run `bun test tests/rate-limiter-immutable.test.ts` for portable read-only-header and quota regressions. After `npm run build`, run `node --test tests/rate-limiter-immutable-node.mjs` on Node.js 22 to exercise native immutable-header guards. Those tests construct redirects without following them and fetch only from temporary loopback servers. They do not perform a real payment or contact an RPC endpoint.

Both rate limiter helpers and their two limiter classes read each supported option property once during setup, validate that observation and install the same value. Stateful getters cannot replace accepted capacity, refill rate, cleanup interval, window limits, key extractor or key generator values after validation; invalid earlier values fail before later options are read.

### Optional structured error handler

```ts
import { Hono } from "hono";
import { structuredErrorLogger } from "kite-x402-hono";

const app = new Hono();
app.onError(structuredErrorLogger({ sink: (line) => console.error(line) }));
```

Register with `app.onError`, not `app.use`: Hono handles route exceptions internally before `next()` returns. This opt-in handler replaces the application's previous error handler. Every caught exception becomes a generic HTTP 500, including thrown HTTP exceptions; return deliberate business responses normally or compose a separate error policy. Existing `createApp()` behavior is unchanged unless you replace its handler explicitly.

Valid incoming `X-Request-ID` values are reused; missing/invalid IDs receive a UUID. IDs are correlation labels, not trusted identities. The response contains `{ error: "internal_error", requestId }` and `Cache-Control: no-store`. Logs are JSON; raw error messages are omitted by default. Only literal `includeStack: true` includes stacks in server logs, which may then contain secrets; the option is read once when the handler is created. This handler does not emit `X-Trace-ID`. A custom outer request-ID middleware should preserve the response ID instead of replacing it.

### Optional receipt cache and CORS allowlist

`ReceiptMemoryCache` stores caller-verified receipts with TTL (milliseconds) and LRU eviction. Both `get` and `has` refresh recency. Inputs/outputs are copied; atomic amounts accept bigint, decimal integer strings, or safe integers (uint256 range). This local cache does not verify payments, provide durable replay protection, or separate chains/assets: callers must scope instances and receipt IDs appropriately. Use the existing `ReceiptStore`/`SettlementReconciler` for indexed receipt queries and reconciliation.

`PaymentAuthCache` accepts only primitive string payment keys, payer addresses and schemes. Non-string values are rejected before modifying the cache or observing its clock; `get()` returns isolated copies for string keys.

`SettlementReconciler.record()` requires a literal boolean `success` value; strings,
numbers and objects are rejected before network binding, deduplication or capacity
eviction. Valid failed receipts keep their permissive amount representation for
telemetry, and only successful amounts enter the total. `query()` snapshots the
`payer`, `success` and `limit` filter fields once, so validation and filtering use
the same observed values for getter-backed filters. These caller-supplied
records remain in-memory bookkeeping, not independent proof of chain settlement.

`SettlementReconciler.record()` requires a finite number for `timestamp` on both
successful and failed receipts. Invalid timestamps throw `Invalid settlement timestamp`
before network binding, deduplication or eviction. Convert a JavaScript `Date`
to a number with `getTime()` before recording it.

`SettlementReconciler.record()` also requires `txHash`, `payer`, `payTo` and
`network` to be primitive strings. JavaScript callers that pass numbers, objects
or boxed `String` values previously hit a `TypeError` from `toLowerCase()`/`trim()`,
or stored a non-primitive identifier; they are now rejected with a validation
`Error` before network binding, deduplication or capacity eviction. An explicit
constructor `network` follows the same rule: a non-primitive, empty, or untrimmed
value is rejected with `Error("Invalid settlement network")` instead of a
`TypeError` from `trim()`, and a boxed `String` is not stored as the binding.
Omitting `network` still binds on the first accepted receipt. `null` or
missing `txHash` keeps the existing "Missing transaction hash" message.
`getByTxHash()` and `getByPayer()` return no match for non-string lookups, and
`query()` rejects a non-string `payer` filter (other than `null`) instead of
silently returning every retained receipt.

`SettlementReconciler.record()` rejects a `null` or non-object receipt with
`Error("Invalid settlement receipt")` instead of a `TypeError`, and a provided
`errorReason` that is not a primitive string with
`Error("Invalid settlement error reason")`, reading that field once. `query()`
rejects arrays, `null` and non-object filters with `Error("Invalid settlement query")`,
and a provided `success` filter that is not a boolean (such as `"true"`, `1`,
`null` or a boxed `Boolean`) with `Error("Invalid query success filter")`
instead of silently returning no receipts.

`SettlementReconciler.record()` also rejects `txHash`, `payer` and `payTo` values
with leading or trailing whitespace, using the same rule already applied to
`network`. Deduplication and payer indexing only fold case, so a padded replay of
a recorded `txHash` used to be retained as a separate settlement and inflate
`totalSettledAmount`, while a padded `payer` split one payer's history and
inflated `uniquePayersCount`. A whitespace-only `txHash` is now rejected with
`Error("Invalid transaction hash in settlement receipt")`; an empty or missing
`txHash` keeps the "Missing transaction hash" message. Empty `payer` and `payTo`
strings remain accepted, and identifiers with internal spaces are unchanged.

`corsAllowlistValidator({ allowedDomains, credentials: false })` is optional middleware for explicit integration, replacing other CORS middleware. Strings are exact serialized HTTP(S) origins; regexes must match the whole origin, with global/sticky flags removed. Enable credentials explicitly only for trusted origins. Only valid preflights return 204; denied preflights return 403; ordinary OPTIONS continues downstream. Payment-Signature and Idempotency-Key are allowed, and payment response headers are exposed. CORS does not authenticate callers or block non-browser requests. Neither utility is automatically enabled by createApp. Construction requires `allowedDomains` to be an array of serialized origin strings or real `RegExp` instances; invalid option shapes and other entries (including `null`, boxed strings and RegExp-like plain objects) are rejected with fixed validation `Error`s instead of a raw `TypeError`, `SyntaxError` or coercion.

### Optional receipt archive amount bounds

`ReceiptStore.saveReceipt` retains its bigint-only input contract. Each
`amountAtomic` must be a nonnegative uint256, including zero and `2^256 - 1`;
invalid values are rejected before cleanup, overwrite or capacity eviction. The
`txHash`, `requestId`, `payerAddress`, `recipientAddress` and `network` metadata
fields must also be non-empty primitive strings; other runtime types (including
empty values, boxed strings and objects) are rejected before any archive state
changes, so no caller-owned reference enters the store. These identifiers must
also have no leading or trailing whitespace, and whitespace-only values are
rejected. Transaction keys and payer indexes only fold case, so a padded replay
of a stored `txHash` used to be archived as a separate receipt and counted again
in `getPayerVolume`, while a padded `payerAddress` split one payer's receipts
and volume across two index entries. Identifiers with internal spaces are
unchanged.
`getPayerVolume` still sums valid receipts with arbitrary-precision bigint, so a
total may exceed the single-transfer limit. Existing retention, FIFO, lowercase
lookup and owned snapshots remain unchanged. This optional in-memory archive
stores caller-provided metadata; it does not verify a payment or prove settlement.

### Offline configuration preflight

Before starting the gateway, run `bun src/cli.ts --check-config` from source (Bun loads your local `.env`), or `bun dist/cli.js --check-config --json` after building. When using a package release that includes this feature, use `bunx kite-x402-hono --check-config`. Exit code 0 means the startup configuration is accepted and 1 means invalid configuration. In CI, add `--fail-on-warning` to exit with code 2 for a valid configuration with warnings. The report still uses `ok` to indicate startup validity.

Use `--json` with a diagnostic command. Without one, the CLI exits 1 and writes
a JSON usage error to stdout instead of starting the gateway.

The check reuses `loadConfig`, aggregates errors across required and optional validated settings, and outputs only field names, fixed guidance and the selected Kite network/asset/atomic price. It never prints credentials, raw URL values or parser exception messages. Unset optional fields retain startup defaults; existing permissive boolean/log settings retain their startup interpretation. Correct invalid fields and rerun to see the combined summary and deployment warnings. Library callers can import `checkConfig(env)` and `formatConfigPreflight(report)`.

Offline preflight warns when an unrecognized `MAINTENANCE_MODE` value leaves draining disabled. Use `true` or `1` to enable draining, or `false` or `0` to explicitly disable it.

Preflight also warns if `UPSTREAM_AUTH_HEADER` names a custom header and `UPSTREAM_AUTH_VALUE` is blank or unset. The gateway strips the caller's value and supplies no replacement credential. This configuration still starts, but `--fail-on-warning` exits with code 2. The default `Authorization` header alone triggers no warning.

If `LOG_FORMAT` or `LOG_ENABLED` is set to an unsupported value, preflight warns
that startup will use JSON format or leave access logging enabled, respectively.
These warnings do not stop startup. In preflight they affect the exit code only with `--fail-on-warning`.

This is offline configuration validation only: it does not bind a server port, contact the upstream or facilitator, prove wallet ownership, or execute a payment. It does not detect misspelled/unknown environment keys. Reachability and real payment acceptance require separate checks.

### Gateway service diagnostics

Use `--network` with `--probe-service` or `--check-challenge`. Only the challenge checker accepts `--amount` and `--pay-to`. Misplaced options exit with status 1 before gateway startup, offline preflight, or diagnostic HTTP requests.

After starting a gateway, run:

```sh
bun src/cli.ts --probe-service http://127.0.0.1:8080 --network testnet
bun dist/cli.js --probe-service http://127.0.0.1:8080 --network testnet --check-price-consistency --json
bun dist/cli.js --probe-service https://your-gateway.example --network mainnet --json
```

Use source or built commands until a package containing the feature is published. No PAY_TO or UPSTREAM_URL is required for this client mode. An explicit expected network is required (`mainnet`, `testnet`, chain ID or CAIP-2). It cannot be combined with `--check-config`. Exit 0 means all three diagnostics passed; exit 1 means a failed check or invalid arguments.

Unlike generic `ReadinessProbe`, which checks transport status for arbitrary targets, this tool reads only `/healthz`, `/readyz` and `/.well-known/x402` on one operator-supplied gateway origin. It verifies HTTP 200 and response shape, expected Kite network, advertised token address/decimals and basic discovery payment fields. Readiness failures distinguish maintenance, facilitator unavailable and network not offered. Other outcomes include unreachable, timeout, redirect, HTTP error, invalid response and network/asset/protocol mismatch. The discovery schema is this wrapper's format, not a universal x402 schema.

For the optional library class `ReadinessProbe`, `check(true)` bypasses a cached snapshot. Concurrent callers share a running probe, including a refresh started while another caller reads the cache.

Requests are concurrent, unauthenticated GETs with redirects disabled, a 5-second per-endpoint deadline (including body) and 64 KiB response limit. A slow `/readyz` can time out even while the gateway's longer facilitator deadline is still running. Set `--timeout-ms` to an integer from 1 to 300000 to adjust the deadline. Library callers can pass `timeoutMs` to `probeService({ origin, expectedNetwork, timeoutMs })`. The deadline bounds the caller’s wait even if an injected fetch ignores its abort signal. The probe attempts to cancel a late response body. The transport is responsible for stopping the underlying I/O and releasing its resources. Reports omit raw bodies, URLs, server error messages and credentials. HTTP is allowed only for localhost development; production targets use HTTPS without paths, credentials, queries or fragments.

When discovery supplies `pricing.usd`, the probe parses it with this wrapper's
price rules and checks that it represents the same quantity as `atomicAmount`
for the expected network's token decimals. Malformed or contradictory supplied
prices report `invalid_response`; omitted USD metadata remains compatible.
Comparison uses integer token units and does not impose a merchant price or
recipient policy. Equivalent leading-zero atomic values remain supported.

This tool reports what the gateway advertises; it does not call `/v1/*`, verify wallet ownership, prove upstream readiness or perform settlement. It does not compare price/receiver against a merchant policy. Use only operator-controlled target input; do not expose arbitrary target URLs as a public web service. Health/readiness requests may appear in access logs and readiness can cause the gateway to query its facilitator.

During a rolling update, use `--check-price-consistency` or set `checkPriceConsistency: true` in the library. Each price supplied by health or readiness is compared with the discovery amount in atomic units. An invalid or different price produces `invalid_response` for that endpoint and CLI exit 1. Omitted prices remain optional. The comparison is off by default.

To check several gateways on the same network in one run, put one origin per line in a UTF-8 text file:

```text
# Test gateways
http://127.0.0.1:8080
http://127.0.0.1:8081
```

```sh
bun src/cli.ts --probe-services-file gateways.txt --network testnet --json
```

Blank lines and lines starting with `#` are ignored. The file can be at most 16384 bytes and contain 1 to 20 gateways. The whole file is validated before any request is sent; invalid or duplicate origins stop the command and report the line number. Up to three gateways are checked concurrently, and each uses the same diagnostics as `--probe-service`. `--timeout-ms` and `--check-price-consistency` apply to every gateway. The combined report follows the file order and includes each validated origin and its line number. A failed gateway does not stop the others. Exit status is 0 only when every gateway passes.

### Save diagnostic reports to a new file

Use `--output PATH` with `--check-config`, `--probe-service`, `--probe-services-file` or `--check-challenge` to save the report to a new UTF-8 file instead of printing it to standard output:

```sh
bun src/cli.ts --probe-service http://127.0.0.1:8080 --network testnet --json --output probe.json
```

The file contains the same text or `--json` report that the command would otherwise print. Failed diagnostic reports and configuration warnings are saved too, and the command keeps its usual exit code. The file is created exclusively and, on POSIX systems, is readable and writable only by its owner. Existing files, directories and symbolic links are never overwritten, including a file created by another process while the diagnostic is running. The parent directory must already exist. Invalid diagnostic arguments do not create a file. If the report cannot be saved, the command exits with 1.

### Optional deep-probe latency

The optional `ReadinessProbe` class measures each target's `latencyMs` with
monotonic elapsed time, including HEAD-to-GET fallback and transport failures.
System wall-clock adjustments cannot produce negative or inflated durations.
Snapshot `timestamp` remains Unix wall time. Cache TTL, concurrent probe sharing,
target revisions and HTTP transport-health rules are unchanged; these helper
results do not prove payment verification, settlement or default gateway readiness.
Failed requests expose only the fixed `Probe request failed` diagnostic in the
`error` field; raw transport exceptions and target URL details are omitted.

### Inspect an unpaid payment challenge

Use an operator-controlled GET endpoint and an independently known payment policy:

```sh
bun src/cli.ts --check-challenge http://127.0.0.1:8080/v1/echo --network testnet --amount 1000000000000000 --pay-to 0x1234567890123456789012345678901234567890 --json
```

`--amount` is the **exact atomic token amount**, not a decimal price: 0.001 pieUSD
on testnet is `1000000000000000`; 0.001 USDC.e on mainnet is `1000`. Replace the
example address with your expected recipient. Do not copy expected values from
an untrusted challenge. Exit status is 0 for a matching alternative, otherwise 1.

The library exports `checkPaymentChallenge({ url, expectedNetwork, expectedAmount,
expectedPayTo, timeoutMs?, signal?, method?, jsonBody? })` and `formatPaymentChallenge(report)`. It requires HTTP
402 and the Base64 `PAYMENT-REQUIRED` header, x402 v2/exact, the pinned Kite token,
an exact amount and recipient match, and a positive integer payment timeout.
Each alternative has a diagnostic code; a match at any index passes. When none
match, the top-level code is the first alternative's failure; inspect
`alternatives` for all reasons. Unknown extensions/resource descriptions are not
validated, and success is not proof that a wallet can sign or a facilitator can
settle the offer.

By default the checker makes one GET without credentials, payment signatures or redirects.
HTTPS is required except localhost HTTP, and target URLs must not embed credentials or
fragments (including a bare trailing `#`). the default request deadline is 5 seconds
(configurable from 1 to 300000 ms via `--timeout-ms` or the library parameter `timeoutMs`). It bounds the encoded header to 64 KiB
and alternatives to 100, cancels the unused body, and reports fixed codes without
remote content or URLs. Keep target URLs free of secrets and use this as an
operator tool, not a public arbitrary-URL endpoint. The CLI defaults to GET and supports explicit POST;
no payment, upstream delivery or on-chain settlement is tested.

Library callers can pass an `AbortSignal` to cancel a challenge check. An already
aborted signal prevents the request; cancellation reports `cancelled`, whereas
the deadline reports `timeout`. Abort reasons are never included in reports.
The first interruption wins. Listeners and timers are removed when the check
finishes. The deadline bounds waiting even if an injected fetch ignores abort;
a late response is discarded and its body cancelled, and a late rejection is
handled. An uncooperative implementation may continue its own background work;
JavaScript that blocks the event loop cannot be interrupted by a timer.

```ts
const controller = new AbortController();
const pending = checkPaymentChallenge({
  url: "https://your-gateway.example/v1/echo",
  expectedNetwork: "testnet",
  expectedAmount: "1000000000000000",
  expectedPayTo: "0x1234567890123456789012345678901234567890",
  signal: controller.signal,
});
controller.abort(); // For example, when the operator closes the diagnostic view.
const report = await pending; // code: "cancelled"
```

### Repeatable local acceptance

Run `npm run acceptance:local` from the checkout (Bun required). For clean JSON,
run `npm run build` once, then `bun dist/local-acceptance.js --json`. An acceptance run
exits 0 only when every assertion passes. After installing a package
containing this feature, run `bun node_modules/kite-x402-hono/dist/local-acceptance.js --json`.

The local, delivery, and summary runners all accept `--help` to print usage and
exit successfully without running the simulation.

The runner uses explicit synthetic testnet configuration, a loopback HTTP server
on an automatically allocated port, and an injected simulated facilitator. It
ignores merchant environment variables and needs no wallet, key, funds or remote
service. It runs configuration preflight, health/readiness/discovery probes and
an unpaid challenge check. Deliberate invalid configuration, network, amount and
recipient cases must be rejected to pass. Any verification, upstream or settlement
call fails acceptance. The server is stopped on success or failure, allowing repeat
and concurrent runs. Raw execution errors are omitted from the report.

Reports have scope `local-simulation-only`, named pass/fail checks and payment
call counts. They demonstrate local diagnostic integration, **not real payments,
upstream delivery, facilitator connectivity or on-chain settlement**. There is no
remote-target option. CI saves `reports/local-acceptance.json` with its evidence
artifacts and also runs the installed tarball's acceptance runner.

### Simulated delivery acceptance

Run `npm run acceptance:delivery`, or after building run
`bun dist/delivery-acceptance.js --json`. Installed packages containing this
feature support `bun node_modules/kite-x402-hono/dist/delivery-acceptance.js --json`.
The runner covers unpaid access, rejected verification, successful delivery,
upstream 503 and refused settlement over loopback HTTP. Each scenario uses a
fresh gateway and verifies status plus exact verify → upstream → settle ordering
where appropriate. Success checks protected content, no-store and a clearly
synthetic receipt; failures must withhold protected content, and upstream failure
must not settle. Servers close after each scenario, including failures.

This separate runner leaves `acceptance:local`'s zero-payment-call contract intact.
It uses a deliberately invalid signature fixture and injected facilitator/upstream
stubs; it does **not** perform cryptographic verification, contact a remote service
or send a transaction. `simulated-delivery-only` JSON contains statuses and simulated
call traces, not wallet proofs or transaction evidence. No merchant environment or
remote target is accepted. CI archives `reports/delivery-acceptance.json` and runs
the installed package. Exit 0 means every scenario passed; otherwise exit 1.

Delivery acceptance also enables an explicit in-memory `PaymentNonceReplayGuard`
and sends a fixed idempotency key with the same synthetic credential on retries.
Its `retries` report checks: successful 200 replay retains the receipt without
another upstream/settlement call; an upstream 503 can recover to 200, settle once,
then replay from cache; refused settlement returns 402 on credential reuse without
another delivery attempt. Initial `scenarios.events` remain initial-attempt traces;
`retries.events` are cumulative across that scenario's attempts. All three checks
must pass. These guarantees apply to the tested opt-in nonce-guard configuration
and in-memory cache lifetime, not all deployments, restarts or distributed workers.
A refused/uncertain settlement must not trigger blind payment retries; this tool
only exercises a deterministic simulated refusal and is not a retrying payment client.

### Shareable acceptance summary

Run `npm run acceptance:report` for a Markdown summary. For a clean file, build
first, then run `bun dist/acceptance-report.js > acceptance-summary.md` or
`bun dist/acceptance-report.js --json > acceptance-summary.json`. An installed
package containing this feature also provides `node_modules/kite-x402-hono/dist/acceptance-report.js`.

Both local suites run; all 21 known diagnostics/delivery/retry checks must pass.
Missing, duplicate, nonboolean or failed checks fail the summary. Schema version 2
reports a fixed reason code and a boolean verdict from the same observed result
for each named check. It omits raw responses,
URLs, addresses, signatures, environment variables and exception details. CI archives
the Markdown summary. Exit 0 means both suites passed; otherwise exit 1.

The summary is local simulation evidence, not signed proof, real cryptographic
verification, chain settlement or npm publication. It does not authenticate supplied
report objects. Retry checks apply to the explicit in-memory nonce guard configuration.

Compare two saved schema 2 summaries with
`npm run acceptance:compare -- baseline-summary.json current-summary.json`.
The command prints a concise human-readable summary by default. Add `--json`
for machine-readable baseline and current results, suite outcomes and per-check
changes. Exit 0 means the comparison completed. Inspect the current result to
determine whether the latest run passed. Invalid or unreadable inputs exit 1.
Add `--fail-on-removed` to exit 2 if any baseline check disappears from its
suite, even when both runs pass. The command still prints the comparison.
Human-readable changed check names escape line separators and other C0/C1
control characters. Literal backslashes are doubled so a name containing
`\n` displays as `\\n`, distinct from a line feed shown as `\n`.
`--json` preserves the original names.
Each summary, suite and check field is read once before classification, so
getter-backed evidence cannot label a change differently from its before/after
evidence.

Saved reports passed to `--from-reports` may use UTF-8 with or without a leading byte order mark (BOM).

See [Acceptance troubleshooting](docs/acceptance-troubleshooting.md) for failure reasons, archive commands, comparison output and exit codes.

See [Diagnostics and acceptance handoff / 诊断与验收交接](docs/diagnostics-handoff.md) for reproduction, package verification and contribution provenance.

### Inspect a POST offer (library)

```ts
import { checkPaymentChallenge } from "kite-x402-hono";
const report = await checkPaymentChallenge({
  url: "https://your-gateway.example/v1/generate",
  expectedNetwork: "testnet",
  expectedAmount: "1000000000000000",
  expectedPayTo: "0x1234567890123456789012345678901234567890",
  method: "POST",
  jsonBody: JSON.stringify({ prompt: "Example input" }),
});
```

`method` defaults to `GET` and accepts only `GET` or `POST`. `jsonBody` is optional
serialized JSON text, limited to 16,384 UTF-8 bytes (including whitespace and quotes).
Any valid JSON value is accepted; invalid JSON, oversized text and a GET body are
rejected before sending. Bodyless POST is allowed. A supplied body is sent unchanged
with `Content-Type: application/json`; no automatic redirects or retries occur.
Reports and fixed validation errors do not include the body. Never put credentials
in the JSON payload. POST performs an actual request and may cause side effects on
an incorrectly protected target even without payment: use operator-controlled
endpoints. This does not sign or pay. See the CLI example below.

### Inspect a POST offer (CLI)

```sh
bun src/cli.ts --check-challenge http://127.0.0.1:8080/v1/echo --network testnet --amount 1000000000000000 --pay-to 0x1234567890123456789012345678901234567890 --method POST --body-file ./request.json --json
```

Use a non-secret JSON fixture in `request.json`. `--method` accepts uppercase GET
or POST and defaults to GET. `--body-file` requires explicit POST and a readable
regular UTF-8 file of at most 16,384 bytes (including whitespace). Relative paths
resolve from the current directory; paths starting with `--` need a `./` prefix.
No stdin or inline-body mode is provided. Omit the file for bodyless POST. Invalid
JSON, UTF-8, missing files and oversized files fail before any HTTP request; errors
do not echo the path or body. These options are only valid in challenge mode.
POST really sends the body to the target: use only operator-controlled endpoints,
which may have side effects if payment protection is misconfigured. No signature,
retry or payment is performed. This feature is Unreleased until separately published.

### Settlement notifications (library)

`SettlementBus.emitSettlement(event)` accepts the declared `payer`, `amount` and
`txHash` fields through normal JavaScript property lookup, including prototype
getters and nonenumerable own properties. It snapshots each field once, validates
and emits the same frozen copy, preserving existing enumerable extra fields.
`payer` and `txHash` must be bare non-empty primitive strings: whitespace-only or
leading/trailing-whitespace identifiers are rejected, and nullish or non-object
events raise `Error("Invalid settlement event")` instead of a `TypeError`.
An invalid own value still shadows an inherited value and is rejected. This is
a synchronous in-process notification utility: listener errors propagate, and
receiving an event does not authenticate a payment or prove chain settlement.

### CLI rejection test isolation

The twelve invalid challenge argument variants run as individually named tests,
each retaining Bun's default test deadline and the existing four-second child
process limit. This avoids charging twelve sequential Windows process startups
to one five-second test budget. Each variant keeps its own localhost request
counter, cleanup and error/privacy assertions. This changes test organization,
not CLI behavior or the number of argument scenarios; the former aggregate test
becomes twelve test results, rather than eleven new behavior cases.

### Optional RPC circuit cooldowns

`RpcCircuitBreakerManager` is an opt-in, in-memory endpoint selector; it does not
send RPC requests or change `createApp` wiring. Within one endpoint's consecutive
failure streak, backward timestamp samples cannot shorten the cooldown measured
from its latest observed failure. Later forward failures still extend that wait.
Recovery retains the strict `now - lastFailureTime > cooldownPeriodMs` boundary.
`recordSuccess` or cooldown recovery ends the streak, so a subsequent failure
starts from its own timestamp; other endpoints retain independent state. Non-finite
clocks remain invalid. This local rule does not provide monotonic elapsed timing,
cross-worker coordination or protection from forward wall-clock jumps. The
constructor accepts only an array of nonempty string endpoints, rejecting strings,
array-like objects and other coercible values rather than treating their
characters or properties as endpoints.

### Idempotency key type validation

`IdempotencyCache.validateKey()` accepts only primitive strings matching the documented key
pattern. Non-string values (numbers, arrays, boxed strings, objects or symbols) now return
`false` instead of being coerced by the regular expression or throwing a `TypeError`.
Empty, overlong and whitespace-containing strings remain invalid; valid keys are unchanged.
This method only validates the local key format and does not authenticate a payment.

### CORS allowlist shape validation

`isValidCorsOrigin(origin, allowedOrigins, credentials)` requires `allowedOrigins` to be an
array. Malformed policies such as a single string, `null`, `undefined`, a `Set` or an
object with an `includes` method now return `false` instead of coercing through
`String.prototype.includes` (which let values like `"https://kite.ai/"` or `"*"` authorize
origins) or throwing a raw `TypeError`. Valid exact-origin arrays, wildcard handling and
the credentialed wildcard restriction are unchanged. This helper is not installed in the
default gateway.
