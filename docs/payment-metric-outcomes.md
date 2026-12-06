# Payment metric outcomes

`PrometheusMetricsExporter` accepts explicit boolean outcomes for verification
and settlement observations. Nonboolean results, including the strings
`"true"`/`"false"`, numeric flags and boxed booleans, throw `TypeError` before any
counter or settled-volume change. JavaScript consumers receive the same runtime
boundary as TypeScript callers.

`incPaymentVerified` counts both valid boolean outcomes as attempts, and counts
`false` as a verification failure. `incPaymentSettled` adds only successful
boolean observations to the settled count and atomic volume; `false` contributes
only to settlement failures. Existing nonnegative-bigint validation remains,
including zero-volume observations and exact large integer text formatting.
Latency, snapshot, reset and metric-name behavior are unchanged.

The exported helper records caller-supplied observations. It does not verify a
facilitator response, confirm on-chain settlement or provide a payment receipt.
This change does not connect it to the default gateway payment path. Regression
tests use synthetic local counter values and perform no wallet signing, RPC or
payment authorization.
