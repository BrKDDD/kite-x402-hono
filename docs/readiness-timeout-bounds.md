# Active readiness probe timeout bounds

The optional exported `ReadinessProbe` accepts finite, positive request timeout
values up to **2,147,483,647 milliseconds**, both in its constructor and in
`addTarget()`. Larger delays can overflow the runtime timer and become a 1 ms
deadline, falsely marking a reachable target unhealthy. Invalid defaults throw
`Invalid probe limits`; invalid target overrides throw `Invalid target timeout`
before changing targets, invalidating a cached result or splitting an active
probe batch.

Existing fractional delays remain accepted and retain the runtime's timer
rounding behavior. The default request timeout remains 3,000 ms. `cacheTtlMs`
uses elapsed-time comparisons rather than a runtime timer, so this request
timeout upper bound does not apply to it. Cache TTL still requires a finite,
positive value.

The regression suite uses local HTTP fixtures and checks rejection atomicity,
the maximum supported delay, concurrent batch sharing and HEAD-to-GET fallback.
Connectivity responses such as HTTP 402 still count as reachable. These checks
do not establish facilitator capabilities, payment authorization or successful
settlement, and this optional helper is separate from the default gateway's
`/readyz` implementation.
