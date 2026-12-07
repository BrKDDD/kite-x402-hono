# Audit trace field snapshots

`AuditTraceEmitter.emit()` accepts the declared fields of
`Omit<AuditEventTrace, "timestamp">` from ordinary objects, typed class getters,
and nonenumerable properties. The declared fields are `traceId`, `eventType`,
`latencyMs`, `payerAddress`, `amountUnits`, `network`, and `metadata`.

The emitter first keeps the existing own enumerable snapshot, including extra
diagnostic fields. For each missing declared field it uses ordinary property
lookup once, retaining a defined value in that same snapshot. Existing own values
continue to shadow prototype values. An undefined optional fallback does not add
a property. Undeclared inherited properties are not copied or evaluated, and the
emitter continues to generate its own timestamp.

Trace ID and latency validation, clone behavior, bounded insertion order and
`clear()` are unchanged. Validation, field getters or cloning can throw; a failed
emit does not append a record or evict an existing one. Input metadata, returned
events and results of `getTraces()` remain deeply isolated by structured cloning.

The regression fixture checks typed prototype getters, nonenumerable fields,
inherited optional fields and stateful single-read getters, with ordinary-object
compatibility, shadowing, clone-failure, isolation and capacity controls. These
are synthetic in-process traces. This standalone helper is not installed in the
default payment path and does not verify a payment or produce tamper-evident
audit proofs. No wallet, signing, RPC or payment is involved.
