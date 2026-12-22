---
'@harmoniq/registry': major
---

Security fixes from the 2026-12 audit. Breaking changes for operators:

- `TRUST_PROXY` is required in production: the IPs or CIDRs of the dashboard and load balancers in front of the registry, or `false`. `true` and hop counts are refused. The Helm chart requires `registry.trustProxy`. Set `HARMONIQ_TRUSTED_PROXY_HOPS` on the dashboard to the number of proxies in front of it (default 1).
- A workspace's or organization's single sign-on and SCIM only accept emails on domains that tenant verified by DNS. Verify domains before upgrading. The `HARMONIQ_DOMAIN_GRACE_DAYS` transition period is gone, and the variable is ignored. `harmoniq-admin sso-identities-audit` lists accounts linked before the fix.
- Sessions from a tenant's single sign-on can't manage MFA, re-authenticate, or export or delete the account (`403 SSO_SCOPED`).
- Images run Node.js 24 with a read-only root filesystem. The `local` storage adapter needs a writable volume (`registry.extraVolumes`).

Also:

- Second-factor codes lock after 5 wrong ones (`429 MFA_LOCKED`).
- SAML assertions sign in once.
- Instance owners on workspace storage need admin MFA, the admin IP allowlist and a recent re-authentication.
- Webhooks and audit sinks add `X-Harmoniq-Signature-256`, `X-Harmoniq-Timestamp` and `X-Harmoniq-Delivery`.
- Write rate limits count per verified caller.
- Logs redact credentials.
- Ended sessions and expired sign-in codes are purged.
- Users can export and delete their own data (`GET /api/me/export`, `DELETE /api/me`).
- Dependency advisories are cleared down to 2 low.
