# Security

Use this template with a trusted upstream and a trusted facilitator. Payment
cryptography and on-chain verification are delegated to the official x402 SDK
and the configured facilitator; the proxy does not independently validate chain
state. Pin dependencies and review updates before upgrading.

The repository lockfile now uses `viem@2.58.19`, which requests `ws@8.23.4`
directly. The temporary root override is no longer needed here. Applications
with older lockfiles may still resolve `ws@8.23.1`. Run `npm ls viem ws` in
the application, update viem within the SDK's supported range, and review the
lockfile. If you added a temporary override, verify the resolved versions
without it before removing it permanently. Run `npm audit --omit=dev` and
your application tests after any change.

Run behind HTTPS with request-rate limits. Keep the receiving wallet separate
from application secrets. No signing key belongs in this wrapper. Never log
payment signatures, authorization headers, full request bodies or `.env`.

This is a bounded-response template, not a hardened multi-tenant API gateway.
An upstream can perform an action before settlement fails. Idempotency and
reconciliation for such actions must be provided by the upstream/application.
Do not automatically retry an indeterminate settlement; treat it as a manual
reconciliation case instead.

Report security issues using GitHub's private vulnerability reporting when
enabled; do not publish credentials or exploitable details in public issues.
