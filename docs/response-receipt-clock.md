# Response receipt clocks

`ResponseSigner` authenticates application receipt fields with a shared HMAC
secret. It is not independent settlement verification, proof of delivery or
public-key non-repudiation.

Signing and freshness verification both require a nonnegative safe-integer
millisecond clock reading. `signReceipt` throws `Invalid receipt clock` when the
local clock cannot supply that value. `verifyReceipt` returns `false` when its
current clock reading is invalid, even if the supplied receipt has a valid HMAC.
It also returns `false` for a non-string `responseBody` value (including `null`,
`undefined`, boxed strings, numbers, booleans and objects) instead of throwing
from body hashing, without changing valid string-body verification.
An unavailable clock must not authenticate an expired receipt by bypassing age
comparisons. This is a local clock-failure boundary, not a claim that a remote
client can replace the process clock.

Valid clock readings retain the existing behavior: future receipts are rejected,
the exact `maxAgeMs` boundary is accepted, and the default age limit remains
300,000 milliseconds. Receipt fields are read once into the existing snapshot.
Valid HMAC payloads, key identifiers, receipt headers and public method signatures
are unchanged. There is no monotonic-clock state or new clock-provider option.

Regression tests use synthetic local HMAC data and controlled clocks; they do not
sign wallet transactions, contact a chain RPC, authorize funds or prove payment.
