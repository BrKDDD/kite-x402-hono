# Concurrent gateway readiness checks

`createApp` coalesces overlapping `/readyz` capability lookups for one app
instance. Requests arriving while a facilitator `getSupported()` call is pending
await that same query, including its success or failure. For example, a burst of
six readiness requests needs one capability lookup rather than six. The default
HTTP facilitator client benefits as well as explicitly supplied clients.

This is only an in-flight optimization. Once the query settles, the reference is
cleared. The next request performs a fresh lookup; successful, invalid and failed
results are not retained by a new TTL cache. Existing network/version/scheme
validation,503 reasons, response shape and `Cache-Control: no-store` stay intact.
Synchronous callback exceptions use the same safe error response and do not pin
future checks.

Each app instance owns its in-flight state. `/healthz` and `/livez` remain local
checks, and maintenance mode does not query the facilitator. Payment-server
initialization remains independent: a slow readiness lookup does not serialize
unpaid challenge initialization or merge verification/settlement operations.
The optional `ReadinessProbeRunner` and its force-refresh/cache semantics are
separate and unchanged.

The regression fixture uses controlled promises to compare backend call counts,
not a latency benchmark. It also exercises the default client against a temporary
loopback HTTP `/v2/supported` endpoint. No real wallet, signature, public RPC or
payment is used. Readiness reports only advertised capabilities; it does not
prove a payment, upstream health or successful chain settlement.
