# Security

Use this template with a trusted upstream and a trusted facilitator. Payment
cryptography and on-chain verification are delegated to the official x402 SDK
and the configured facilitator; the proxy does not independently validate chain
state. Pin dependencies and review updates before upgrading.

This repository temporarily overrides `ws@8.23.1` to `8.23.4` while viem
pins the older version. npm only applies overrides from the root project.
If you install this package, run `npm ls ws` and `npm audit --omit=dev`
in your application. If it still resolves 8.23.1, review the same override
in your root package.json, refresh your lockfile and retest. Recheck the
override when upgrading viem.

For applications that still resolve the affected version, merge this setting
into the application's existing root configuration and run `npm install`,
`npm ls ws`, `npm audit --omit=dev` and the application tests again.

```json
{
  "overrides": {
    "ws@8.23.1": "8.23.4"
  }
}
```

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
