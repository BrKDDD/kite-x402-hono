# Token bucket model regressions

`tests/token-bucket-model.test.ts` checks the public `TokenBucketRateLimiter` and
`AdaptiveRateLimiter` methods against a deterministic virtual debt-time model.
The model records when accepted costs would be fully repaid, rather than copying
the implementation's token counters, refill updates or cleanup loops. It does
not inspect either limiter's private fields.

Three fixed seeds, three rate/capacity combinations per limiter and 1,024 actions
per trace produce 18 traces and 18,432 actions in six test cases. The traces mix
consumption, rejection, per-key resets and the token limiter's global reset,
with empty and special-looking string keys. Adaptive costs and capacities also
include fractional values and costs above capacity. Every verdict, remaining
whole-token count, reset delay and advertised limit is checked.

These tests use explicit nondecreasing finite times and exact binary fractions.
They cover token-budget semantics through idle cleanup without relying on an
internal bucket count. They are not a clock-rollback, concurrency, distributed
rate-limiting, timing-performance or HTTP middleware integration proof. The
existing targeted tests remain responsible for those separate supported
behaviors.

This is a test enhancement: the current production implementation is expected
to pass. It adds no production code, public API or default application wiring.
All operations are local and synthetic; there are no wallet signatures, chain
RPCs, authorization grants or payments.
