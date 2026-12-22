# @harmoniq/registry

## 3.0.0

### Major Changes

- 4e827b9: Security fixes from the 2026-12 audit. Breaking changes for operators:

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

## 2.0.0

### Major Changes

- 58c3f4b: Breaking changes for operators:

  - New workspaces start without a default host app. Create the host app before registering modules, or pass `--host-app`/`HARMONIQ_HOST_APP` from the CLI and build plugin.
  - Production deploys validate the bundle by default (`HARMONIQ_VALIDATE_BUNDLES`; `0` turns it off). A bundle URL the registry can't reach, such as an internal CDN not on `HARMONIQ_OUTBOUND_ALLOW`, is refused with `422`.
  - `/metrics` answers `403` in production unless `HARMONIQ_METRICS_TOKEN`, `HARMONIQ_METRICS_PORT` or `HARMONIQ_METRICS_PUBLIC=1` is set.
  - Client errors that aren't an `AppError` carry status-named codes (`RATE_LIMITED`, `NOT_FOUND`, …) instead of `FST_…` or `BAD_REQUEST`.

  Also: `HARMONIQ_OUTBOUND_ALLOW` lets outbound requests reach internal targets; dependencies were updated to clear high and critical audit findings, including zod 4.
