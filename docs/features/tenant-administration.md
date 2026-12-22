# Feature: Tenant Lifecycle & Tenant Administration

> **Requirement IDs:** `MT-07`–`MT-12`, `TLC-01`–`TLC-08`, `PPL-01`–`PPL-08`, `POL-01`–`POL-09`, `DOM-01`–`DOM-05`, `PLN-04`–`PLN-06`, `USG-01`–`USG-04`, `SES-01`–`SES-04`, `AUD-05`–`AUD-09`, `INST-19`–`INST-22`, `TAD-01`–`TAD-10`  
> **Status:** `in-progress`  
> **Phase:** Phase 9 (M5.1–M5.9)

This feature completes the multi-tenant model introduced with organizations (M4.7) and the instance admin (M4.8). It covers lifecycle integrity from creation to purge, onboarding and offboarding, organization-wide policy, usage and quotas, identity hardening, audit streaming, and a tenant admin dashboard that lets an organization run itself without instance-admin help.

---

## Overview

Harmoniq's tenants form three levels: **Instance → Organization → Workspace**. Workspaces are the RLS tenant. Organizations group workspaces and carry SSO, SCIM, org keys and a cross-workspace audit log. The [gap analysis](../multi-tenancy-gap-analysis.md) (2026-10-11) found that this model is sound, but enterprise tenants hit gaps in their first weeks:

- **Integrity:** workspaces created by org keys can never get an owner; deleting a workspace erases its audit trail and leaves bundles and published manifests in storage; SSO trusted domains are unverified and match across tenants; removing an org member leaves their workspace access and keys.
- **Administration:** invitations aren't emailed; there are no org settings, people, usage or policy pages; org keys lack expiry, module scope and rotation in the UI; audit shows raw ids.
- **Commercial:** plans gate four features but have no numeric quotas and no usage metering (INST-09 storage bytes missing).
- **Security:** no MFA outside SSO, a fixed 30-day session, no IP allowlists, pull-only audit.

The audience is org admins (self-service tenant administration), security and compliance reviewers (policy, audit, offboarding) and operators of hosted or large self-hosted instances (quotas, suspension, support access).

## Requirements

| ID                                                      | Requirement                                                                                                                                                                                                        | Status                                      |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `MT-07`–`MT-10`                                         | Org-scope RLS (`withOrg`), system-client rule for routes, cross-org isolation suite                                                                                                                                | ✅ Done (9.1)                               |
| `MT-11`                                                 | Production refuses to start while the app role accepts the placeholder password                                                                                                                                    | ✅ Done (9.1)                               |
| `TLC-05`                                                | Every workspace can get an owner: org admins act as owners while none has joined and can always assign owners; `owners` on org workspace creation                                                                  | ✅ Done (9.1, including Terraform `owners`) |
| `DOM-01`–`DOM-05`                                       | Verified domains (DNS TXT), one verified owner per domain, discovery and trusted emails on verified domains, grace period, daily re-checks                                                                         | ✅ Done (9.1)                               |
| `PPL-04`, `PPL-05`                                      | Offboarding: org member removal cascades to workspaces, keys and org-SSO sessions; workspace member removal revokes their keys                                                                                     | ✅ Done (9.1)                               |
| `TLC-03`                                                | Purge after the restore window: bundles and published copies (bucket and instance storage), rows; slug released                                                                                                    | ✅ Done (9.2)                               |
| `TLC-01`, `TLC-02`, `TLC-04`, `TLC-08`                  | Owner self-delete, soft delete and restore, org suspension, creation policy                                                                                                                                        | ✅ Done (9.2)                               |
| `TLC-06`, `TLC-07`                                      | Ownership transfers the recipient accepts; tenant exports as streamed JSON Lines                                                                                                                                   | ✅ Done (9.2)                               |
| `AUD-05`                                                | Audit history survives workspace deletion; retention GC; export of a deleted workspace's log                                                                                                                       | ✅ Done (9.2 item, delivered with 9.1)      |
| `PPL-01`–`PPL-03`, `PPL-06`–`PPL-08`                    | Invitations (emailed, expiring, resend, revoke, accept link), People directory, implicit org admins on members, access requests, org auditor and billing roles                                                     | ✅ Done (9.3)                               |
| `TAD-01`, `TAD-04`–`TAD-08`, `AUD-07`, `AUD-08`         | Org settings page, org key rotation and parity, paginated org home and catalog with status, consumers and filters, shared navigation, readable audit actors and filters                                            | ✅ Done (9.4)                               |
| `POL-01`–`POL-09`, `TAD-03`                             | Organization policy: approval defaults (complete `ORG-08`), key limits, retention floor, org freeze windows with override, locked SSO, session limits, IP allowlist, effective policy per workspace, policies page | ✅ Done (9.5)                               |
| `PLN-04`–`PLN-06`, `USG-01`–`USG-04`, `MT-12`, `TAD-02` | Usage metering, numeric quotas, overrides and trials, per-tenant API rate limits, usage pages (complete `INST-09`)                                                                                                 | ✅ Done (9.6)                               |
| `SES-01`–`SES-04`                                       | Session limits as instance settings, session list and revocation, TOTP MFA with recovery codes and org `requireMfa`, user suspension                                                                               | ✅ Done (9.7)                               |
| `AUD-06`, `AUD-09`, `TAD-09`, `TAD-10`                  | Audit streaming to HTTPS and S3 sinks, hash-chained audit with verification, org notifications (email, Slack, Teams) and org webhooks                                                                              | ✅ Done (9.8)                               |
| `INST-26`, `INST-31`–`INST-35`                          | Operator security and automation: encryption keyring, admin roles, step-up, instance API keys and Terraform, runtime settings with history and export (in [instance admin](./instance-admin-and-byob-storage.md))  | ✅ Done (Phase 9.9)                         |
| `INST-19`–`INST-22`                                     | Operator tooling: organization administration, support access, user and workspace CSV, announcements (with the rest of system administration in [instance admin](./instance-admin-and-byob-storage.md))            | ✅ Done (Phase 9.10)                        |

See [`docs/requirements.md §19`](../requirements.md) for the full specification and [`implementation-plan.md` Phase 9](../implementation-plan.md) for the task checklists.

## Architecture Notes

### Organization-scoped RLS (ADR-010)

Organization tables move under RLS with a second setting, `app.current_org_id`. A new `withOrg(orgId, fn)` helper in `@harmoniq/db` mirrors `withTenant`. It resolves the org's workspace ids with the system client and sets both `app.current_org_id` and `app.current_org_workspace_ids` local to the transaction. Workspace-scoped policies gain one clause:

```sql
USING (
  "workspaceId" = current_setting('app.current_workspace_id', TRUE)
  OR "workspaceId" = ANY (string_to_array(current_setting('app.current_org_workspace_ids', TRUE), ','))
)
```

Cross-workspace org views (home, catalog, audit, usage, people) then run as the app role and can only see the org's own workspaces. A bug that drops the `organizationId` filter returns nothing extra. The system client stays for tenant resolution, authentication, jobs and instance-admin routes. The lint rule `harmoniq/no-system-db-in-routes` keeps it that way (MT-09).

### Tenant lifecycle states (ADR-011)

```text
active ──suspend──▶ suspended ──unsuspend──▶ active
  │                     │
  └──────delete─────────┴──▶ deleted (deletedAt, purgeAfter) ──restore──▶ active
                                   │
                                   └──purgeAfter passed──▶ purged (rows and objects gone; audit kept)
```

- **Suspended:** reads and manifests are served; writes get `403 WORKSPACE_SUSPENDED` (INST-09). Org suspension applies this to every workspace of the org and to org keys.
- **Deleted:** writes get `410 WORKSPACE_DELETED`; manifests get `410 Gone`; the slug stays reserved; restore is possible until `purgeAfter`.
- **Purge (`tenant.purge` job):** collects version `storagePath`s with `storageBackend` and the published paths of every environment, deletes the objects (instance storage or the workspace bucket), drops cache keys, then deletes the rows. Every step is idempotent, so a failed run is simply retried.
- **Audit tables** lose their cascading foreign keys to `Workspace` and `Organization` (the ids stay, indexed). Audit rows survive the purge and are removed `HARMONIQ_AUDIT_RETENTION_DAYS` after it. RLS is unaffected because it keys on the id column, not the relation.

### Ownership (TLC-05)

Org-key workspace creation (IaC-01) accepts `owners` (emails), which become invitations with the `owner` role. Until a workspace has a joined owner, `requireWorkspace` gives org admins `owner` instead of `admin`. Org admins may assign `owner` in their org's workspaces at any time, through `assertCanAssign` with an org-admin check. The last-owner guards are unchanged.

### Offboarding (PPL-04/05)

Org member removal reuses the org SCIM deprovisioning routine (`services/scim.ts` / `orgProvisioning.ts`), which already removes workspace memberships, revokes keys and ends org-SSO sessions. One code path therefore serves SCIM, SSO group changes and manual removal. Keys are attributed through `ApiKey.createdBy`. Org keys created by the user (`OrgApiKey.createdBy`) are revoked too unless `keepKeys=true`.

### Invitations (PPL-01/02)

Today an invitation is a `WorkspaceMember` row with `joinedAt = null` plus a `User` row created for the email, and org members are added without any pending state. The new `Invitation` table is the single pending state for both scopes:

- The token (32 random bytes) is sent by email and stored as a sha256 hash.
- Acceptance requires a session whose verified email matches the invited one, then creates the membership in the same transaction.
- Without a mailer, the first sign-in with a matching email accepts the invitation, which preserves today's behaviour.

The migration converts pending `WorkspaceMember` rows into invitations. `POST …/members` keeps working: it creates an invitation, or a membership for a user who is already a member of the organization.

### Verified domains (DOM-01–05)

A `VerifiedDomain` row with a unique `domain` belongs to one organization or one standalone workspace. Verification is a DNS TXT lookup of `harmoniq-verification=<token>` through the outbound guard. SSO discovery becomes an indexed lookup (`VerifiedDomain` → owner → SSO config) instead of scanning every `WorkspaceConfig` and `Organization`. Unverified `trustedDomains` keep JIT and domain join working during the grace period but never route discovery, which closes the cross-tenant login-routing issue.

### Policy resolution (POL-09)

`services/policy.ts` merges the instance, org (`OrgPolicy`) and workspace values, field by field, with "strictest wins":

| Field                                                    | Strictest means                 |
| -------------------------------------------------------- | ------------------------------- |
| `requiredApprovers`                                      | maximum                         |
| `eligibleRoles`, `allowedKeyScopes`                      | intersection                    |
| `maxApiKeyDays`, `sessionMaxHours`, `idleTimeoutMinutes` | minimum                         |
| `minRetentionDays`                                       | maximum                         |
| `ipAllowlist`                                            | intersection of non-empty lists |
| booleans (`lockSso`, `requireMfa`)                       | OR                              |

Each value carries its source (`instance` / `organization` / `workspace`) for the dashboard. The approval gate reads the effective policy, so org approval defaults (ORG-08) need no copy in each workspace and apply to workspaces created later.

### Usage metering and quotas (ADR-012)

- **Counters:** request-path counters (manifest requests, health events) are kept per replica in memory. They are flushed every 60 s with an additive upsert into `UsageDaily`, so the manifest path never waits on the database. Losing a replica loses at most a minute of counts, which is acceptable for usage display and soft quotas. Deploys are counted transactionally.
- **Storage:** `ModuleVersion.sizeBytes` is recorded at deploy. A nightly `usage.snapshot` job writes storage, members and keys.
- **Quotas:** the `Quotas` service sits next to `Plans` and reads `HARMONIQ_PLAN_LIMITS` plus per-tenant overrides. It is checked in create routes (`402 QUOTA_EXCEEDED`) and is unlimited when `HARMONIQ_PLAN_ENFORCEMENT` is off (PLN-02).

### Support access (INST-20)

Instance admins no longer get workspace access implicitly. Only the storage routes use `allowInstanceAdmin` today, and they keep it. A `SupportGrant` admits read permissions only, until it expires. It is recorded in `InstanceAuditEvent` and in the tenant's audit log, and `GET /api/workspaces/:ws` and the org home report active grants so the tenant sees a banner.

### New configuration

| Variable / setting              | Default                  | Requirement |
| ------------------------------- | ------------------------ | ----------- |
| `HARMONIQ_TENANT_RESTORE_DAYS`  | `30`                     | TLC-02      |
| `HARMONIQ_AUDIT_RETENTION_DAYS` | `400`                    | AUD-05      |
| `HARMONIQ_DOMAIN_GRACE_DAYS`    | ignored since H-1        | DOM-04      |
| `HARMONIQ_PLAN_LIMITS`          | unlimited                | PLN-04      |
| `HARMONIQ_API_RATE_LIMIT*`      | current global           | MT-12       |
| setting `tenancy.creation`      | `anyone`                 | TLC-08      |
| setting `auth.session`          | 30 days, no idle timeout | SES-01      |
| setting `announcement`          | none                     | INST-22     |

## Breaking Changes

**YES** (behavioural, staged across Phase 9), each with a migration path:

| Change                                                                                                                                                                                                                                                                                                        | Migration path                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deleting a workspace or org is a soft delete; manifests of a deleted workspace answer `410` instead of `404`                                                                                                                                                                                                  | Set `HARMONIQ_TENANT_RESTORE_DAYS=0` for immediate purge. `@harmoniq/client` is updated in 9.2 to treat `410` like `404` (fallback manifest).                                 |
| SSO discovery uses verified domains only                                                                                                                                                                                                                                                                      | Verify domains before upgrading: since H-1 (2026-12) unverified domains never count, for discovery, sign-in or join.                                                          |
| Removing an org member removes their workspace memberships, created keys and org-SSO sessions; `DELETE /api/orgs/:org/members/:id` answers `200` with the effects instead of `204`                                                                                                                            | `?keepKeys=true` keeps keys; the confirmation lists effects. SCIM behaviour is unchanged. Clients that expected an empty `204` body should accept `200`.                      |
| SSO discovery no longer picks the first of several workspaces or organizations listing the same unverified domain                                                                                                                                                                                             | Verify the domain; until then such a domain returns `404` from discovery (users can still choose the workspace's SSO directly).                                               |
| Pending workspace invitations become `Invitation` rows (7-day expiry from the migration); `GET /api/workspaces/:ws/members` lists only memberships (plus implicit org admins with `id: null`) and returns invitations in `invitations`; `POST …/members` answers with the invitation (`acceptUrl`, `emailed`) | Data migration; resend from the dashboard for a link. Clients reading `status: "invited"` from the members list read `invitations` instead.                                   |
| `GET /api/orgs/:org` and `GET /api/orgs/:org/modules` return at most `limit` (default 50, up to 200) rows with `nextCursor`; the catalog leaves out modules of deleted workspaces, and recent deploys leave out deleted workspaces                                                                            | Follow `nextCursor`, or pass `limit=200`.                                                                                                                                     |
| An org key issued by another org key has `createdBy: null` (it held the issuing key's id)                                                                                                                                                                                                                     | Issued keys are recorded in the `org.key_create` audit event with the acting key.                                                                                             |
| The RLS migration no longer creates `harmoniq_app`                                                                                                                                                                                                                                                            | Only affects new databases: run `scripts/bootstrap-db.ts` or `docker/init.sql` first (already documented in `self-hosting.md`).                                               |
| `AuditEvent` / `ScimAuditEvent` lose their cascading FK to `Workspace`: a deleted workspace's events stay until retention                                                                                                                                                                                     | Schema-only; `HARMONIQ_AUDIT_RETENTION_DAYS` (default 400) sets how long. Code that counted on audit rows disappearing with the workspace must filter by existing workspaces. |
| With plan enforcement on, quotas refuse creates past the plan's limits (`402 QUOTA_EXCEEDED`); defaults apply unless `HARMONIQ_PLAN_LIMITS` is set                                                                                                                                                            | Self-hosters without enforcement see no change. Hosted instances: set `HARMONIQ_PLAN_LIMITS` before upgrading, or give tenants overrides.                                     |
| Writes to workspace and organization routes share a per-tenant budget instead of a per-credential one; deploys are limited per workspace (was per IP), health reports per workspace (was per workspace and IP)                                                                                                | Raise `HARMONIQ_API_RATE_LIMIT*`, `HARMONIQ_DEPLOY_RATE_LIMIT*` or `HARMONIQ_HEALTH_RATE_LIMIT*`.                                                                             |
| `PUT /api/admin/{workspaces,orgs}/:slug/plan` answers `{ slug, plan, expiresAt, basePlan, overrides }`                                                                                                                                                                                                        | Additive.                                                                                                                                                                     |
| A sign-in by a user who turned MFA on answers `{ mfaRequired, challenge }` instead of tokens                                                                                                                                                                                                                  | Only for users who enrol. API clients signing users in must call `POST /api/auth/mfa/verify`.                                                                                 |
| Access tokens of an ended session or a suspended user stop at once (they used to last up to 15 minutes)                                                                                                                                                                                                       | None.                                                                                                                                                                         |
| Audit CSV and JSON Lines exports gain `id`, `chainSeq`, `prevHash` and `hash` (CSV: at the end of each row)                                                                                                                                                                                                   | Readers that check the exact header should accept the new columns.                                                                                                            |
| Audit tables get a `BEFORE INSERT` trigger; the migration backfills the chain over existing rows                                                                                                                                                                                                              | Plan for the backfill on large audit tables (it updates every row once).                                                                                                      |

All API additions are additive. New org roles don't change the meaning of `org_admin` / `org_member`.

---

## Change History

### 2026-12-20 — Single sign-on and SCIM rely on verified domains only (H-1)

**Type:** security
**PR / Branch:** `fix/security-audit-2026-12`
**Refs:** DOM-01..04, SSO-25, ORG-05..07, H-1 (security audit 2026-12)

#### What changed

- A workspace's or organization's IdP signs in, and its SCIM client provisions, only emails on domains it verified (a workspace also those of its organization). Listing a domain in `trustedDomains` is no longer enough.
- DOM-04's grace period is retired: discovery, trusted emails (`email_verified` fallback) and domain auto-join use verified domains only. `HARMONIQ_DOMAIN_GRACE_DAYS` is ignored, with a startup warning.

#### Why

An IdP asserts whatever email its admins choose. Listing a domain proves nothing, so a tenant could sign in as any account on the instance.

#### Breaking changes

Tenants using SSO or SCIM must verify their email domains (**Single sign-on → Verified domains**) before upgrading; otherwise their members' sign-ins are refused. Run `harmoniq-admin sso-identities-audit` to review links made before the fix.

#### Testing

`domains.test.ts`, `ssoAccountBinding.test.ts`, `orgSso.test.ts`, `scim.test.ts`.

### 2026-12-19 — Workspaces start without a host app

**Type:** feature
**PR / Branch:** fix/findings-phase-2
**Refs:** ORG-08, TLC-05, IaC-01

#### What changed

- `POST /api/workspaces` and `POST /api/orgs/:org/workspaces` take `defaultHostApp`, **default `false`**: a new workspace has no host apps, and the first one created becomes the default (so legacy manifest URLs and `doctor` keep working). `defaultHostApp: true` creates the `default` host app with `staging` and `production`, as every workspace got before.
- Dashboard: both create-workspace forms have "Start with a default host app", checked by default, so the dashboard's quick start is unchanged.
- Terraform: `harmoniq_workspace.default_host_app` (default `false`, applied at creation only).
- The e2e scripts (`scripts/e2e-core-loop.sh`, `examples/vite-mf/e2e.mjs`) ask for the default host app they deploy to.

#### Why

Callers that create their own host apps (IaC, scripts) got an extra, unused host app that showed in counts. With no production deployments yet, the default changed directly instead of through a deprecation period.

#### Breaking changes

API and Terraform callers that relied on the automatic `default` host app must send `defaultHostApp: true` (`default_host_app = true`), or create their host apps.

#### Testing

`workspaceDefaults.test.ts`; tests that use the `default` host app as a fixture now request it. Terraform: client unit test, acceptance test `TestAccFullStack` against a development registry.

### What changed

- `POST /api/workspaces` and `POST /api/orgs/:org/workspaces` take `defaultHostApp` (default `true`). With `false` no `default` host app is created; the first host app created becomes the default, so legacy manifest URLs and `doctor` keep working.

#### Why

Callers that create their own host apps (IaC, scripts) got an extra, unused host app that showed in counts.

#### Testing

`workspaceDefaults.test.ts`.

### 2026-10-13 — Phase 9.10: system admin dashboard and operations

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** INST-19–INST-22, INST-27–INST-30, INST-36–INST-39

#### What changed

- Instance-side work, described in [instance admin](./instance-admin-and-byob-storage.md#change-history).
- What tenants see:
  - Workspace owners and admins, and organization admins, see a banner while an instance admin has read-only support access. `GET /api/workspaces/:ws` and `GET /api/orgs/:org` list it in `supportAccess`, and their audit logs record `support.access_granted` and `support.access_revoked`.
  - Every page shows the instance's announcement, and a maintenance window before and while it runs. During maintenance, changes answer `503 MAINTENANCE`.
  - An email change started by an instance admin applies only once the new address confirms it.

#### Testing

See the instance admin entry.

### 2026-10-12 — Phase 9.9: operator security and automation

**Type:** security  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** INST-26, INST-31–INST-35

#### What changed

- Instance-side work, described in [instance admin](./instance-admin-and-byob-storage.md#change-history): keyring and re-seal, admin roles and invitations, step-up re-authentication, instance API keys, runtime settings for plans, rate limits, GC and bundles, settings history with export and import.
- What tenants see:
  - Quota and plan changes made by instance admins, by the panel, Terraform or an import, apply at once and emit `plan.changed`.
  - A new workspace's retention comes from the `gc` setting.

#### Testing

See the instance admin entry. The registry suite: 69 files, 467 tests.

### 2026-10-12 — Phase 9.8: audit streaming, hash chain, org notifications and webhooks

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** AUD-06, AUD-09, TAD-09, TAD-10

#### What changed

- **AUD-09:**
  - Migration `20261012180000_audit_hash_chain`: `chainSeq`, `prevHash` and `hash` on the three audit tables. The `harmoniq_audit_chain` trigger sets them, with a per-scope advisory lock, and existing rows are backfilled.
  - Verify endpoints for workspaces, organizations and the instance.
  - Chain fields in exports and in the tenant export. `services/auditChain.ts` recomputes the hashes outside the database, including jsonb's canonical text.
- **TAD-10:**
  - Migration `20261012200000_org_webhooks_notifications_sinks`.
  - Org webhooks are delivered by the WHK engine through a table adapter (`org-webhook.deliver`).
  - The org routes' audit actions become organization events, sent only once the request succeeds. Quotas, plan changes, approval requests, invitations, restores and lost domain verification emit theirs.
- **TAD-09:** notification channels (email through the mailer; Slack and Teams incoming webhooks through the outbound guard), sent by `notify.send` with retries, plus a test message.
- **AUD-06:**
  - Audit sinks (HTTPS with an HMAC secret, or S3-compatible). `audit.stream` runs every minute from each sink's cursor and delivers at least once.
  - After 10 failures a batch becomes a dead letter that can be resent. S3 objects are written per hour.
  - New sinks start from now unless `backfill`.
- **Dashboard:** `/orgs/:org/integrations` for notifications, webhooks and audit streams, and "Verify the audit trail" on the org, workspace and instance audit pages.

#### Testing

- `auditChain.test.ts`:
  - hashes match the TypeScript version;
  - concurrent inserts keep one chain;
  - a changed, removed or relinked row is detected;
  - exports include the chain;
  - the instance chain verifies.
- `orgEvents.test.ts`:
  - webhook CRUD, the one-time secret and private URLs;
  - events only after successful requests;
  - delivery to subscribed endpoints and channels only;
  - signatures, retries and dead letters;
  - email, Slack and failure recording;
  - a sentence for every event;
  - workspace quota events reaching the organization.
- `auditStream.test.ts`:
  - ordering across scopes, HMAC and cursor resume;
  - at-least-once resending, dead letters and their resend;
  - the S3 layout;
  - from now versus backfill.

Registry: 66 files, 452 tests. The integrations page (admin, and 404 for a member) and the three verify checks were fetched against a local registry.

### 2026-10-12 — Phase 9.7: identity and session security

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** SES-01–SES-04, TAD-08

#### What changed

- **Migration** `20261012150000_identity_security`:
  - `User`: suspension and MFA columns.
  - `RefreshToken`: `mfaVerified`, `ip` and `userAgent`.
  - `OrgPolicy.requireMfa`.
- **SES-01:** `auth.session` (`maxDays`, `idleMinutes`) replaces the fixed 30 days, and is editable in the admin panel. `AuthService.sessionLimits` combines it with the organizations' POL-07 limits.
- **SES-02:**
  - `/api/me/sessions` lists and ends sessions.
  - Access tokens carry the session id (`sid`), and the registry refuses those of ended sessions.
  - The dashboard forwards the browser's user agent and IP.
- **SES-03:**
  - `services/totp.ts`, `routes/account.ts` (setup, enable, recovery codes, disable), and the challenge with `POST /api/auth/mfa/verify`.
  - `requireMfa` is enforced with the IP policy in `requireWorkspace` and `requireOrg`, and SSO sessions are exempt.
  - Admins can reset a user's MFA.
- **SES-04:** suspend and unsuspend users. Sign-in, refresh, live access tokens and keys the user created are refused. Neither yourself nor the last active instance admin can be suspended.
- **Dashboard:**
  - `/account` (sessions, MFA) and `/account/mfa` (QR code from the `qrcode` package, rendered on the server), linked from the user menu (completes TAD-08).
  - `/auth/mfa` for the code.
  - Admin users: suspend, unsuspend, reset MFA, badges.
  - Session limits in the admin auth settings.
  - `requireMfa` on the policies page.

#### Testing

`identitySecurity.test.ts` covers:

- the RFC 6238 test vector, the window and replay;
- instance session limits shortened (only) by org policy, with the idle timeout at refresh;
- the session list scoped to its user, ending one (its token stops at once) and ending all others;
- TOTP enrolment, the sign-in challenge, wrong and replayed codes, single-use recovery codes, tenant SSO exempt, and turning MFA off with a code;
- `requireMfa` on workspace and org routes, verified and SSO sessions passing;
- suspension refusing sign-in, refresh, the live token and the user's key, then unsuspend restoring them;
- the admin MFA reset.

Registry: 63 files, 436 tests. The browser flow (dev sign-in, the MFA cookie, a wrong then a right code, the account page) was run against a local registry and dashboard.

### 2026-10-12 — Phase 9.6: usage, quotas and plans

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** PLN-04–PLN-06, USG-01–USG-04, MT-12, TAD-02, INST-09

#### What changed

- **USG-01:**
  - `UsageDaily` (migration `20261012120000_usage_and_quotas`, RLS).
  - `services/usage.ts` counts served manifests (304s and cache hits included), deploys and promotes, and accepted health events per replica, and adds them to the day's row every minute (ADR-012).
  - The nightly `usage.snapshot` records storage, members and keys, and drops rows after 13 months.
- **USG-02:** `ModuleVersion.sizeBytes` comes from validation, or from `sizeBytes` in the deploy body. The admin workspace list shows `storageBytes` (INST-09). The registry doesn't `HEAD` arbitrary bundle URLs, to avoid SSRF.
- **PLN-04/05:**
  - Quotas by plan (`HARMONIQ_PLAN_LIMITS`). `services/quotas.ts` checks them on org workspace creation and attach, invitations and access approvals, modules, environments, webhooks, deploys and promotes, and GitOps plans.
  - A refused create gets `402 QUOTA_EXCEEDED` with the limit and the usage.
- **PLN-06:**
  - `planOverrides`, `planExpiresAt` and `basePlan` on workspaces and organizations.
  - `services/plans.ts` resolves entitlements: plan features and limits, then the organization's overrides, then the workspace's.
  - The hourly `plans.expire` job falls back to the base plan and audits it.
- **USG-03:** usage APIs for workspaces, organizations (admin, billing and auditor) and the instance, as JSON or CSV.
- **USG-04:** `plan.changed`, `quota.warning` (at 80%) and `quota.exceeded` are audited and sent to the workspace's webhooks (and, since 9.8, the organization's).
- **MT-12:** tenant writes, deploys and health reports are limited per workspace or organization, by plan.
- **Dashboard:**
  - `/orgs/:org/usage` (TAD-02): bars, trends, 30 or 90 days, CSV.
  - A usage card in workspace settings.
  - An 80% banner for workspace admins.
  - `/admin/usage`, and storage in the admin workspace list.
  - Trial and overrides on the admin plan form.

#### Testing

`usageQuotas.test.ts` covers:

- each quota on its route, with the 402 details and the 80% warning;
- storage and deploys per month;
- overrides that grant a feature and lift a quota;
- a trial and its expiry job, with its audit;
- no limits without enforcement;
- the organization's workspace quota;
- manifest metering with a 304 and an unserved request, plus additive flushes under concurrency;
- the nightly snapshot;
- usage API permissions (billing yes, member no) and CSV;
- the admin usage report and the storage column;
- a per-workspace write budget shared by a session and a key.

Registry: 62 files, 429 tests. Usage pages were fetched as org admin, billing member and member, and as instance admin, against a local registry with low quotas (the 80% banner shown).

### 2026-10-12 — Phase 9.5: organization policy

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** POL-01–POL-09, TAD-03, ORG-08

#### What changed

- **POL-01:** `OrgPolicy` (migration `20261012090000_org_policy`). It has org RLS, and the organization's workspaces can read it. `GET`/`PUT /api/orgs/:org/policy`; every save records the changed fields before and after (`org.policy_updated`).
- **POL-02:** approval defaults by environment pattern apply to every workspace (`services/policy.ts`, `approvalRuleFor`). A workspace's own policy is tightened to the default, and a weaker one is refused (`409 POLICY_VIOLATION`) through the API and in GitOps plans.
- **POL-03:** key lifetime and scopes are enforced on create and rotate, for workspace and org keys. A rotated key's expiry is capped. Key lists show `policyViolations`.
- **POL-04:** the retention floor applies on `PATCH` and in GC.
- **POL-05:** org freeze windows lock matching environments in every workspace. Only an org admin's override lifts them, and every change made under the override records it.
- **POL-06:** locked SSO: workspace SSO is ignored in sign-in, discovery and forced SSO, and saving it is refused.
- **POL-07:** session lifetime and idle timeout are enforced at refresh. The strictest policy among the user's organizations applies.
- **POL-08:** IP allowlist for users and keys on workspace and org routes, and on manifests and health when included. Saving a list that excludes yourself is refused. Manifest checks use an in-memory map, refreshed every 30 s, so they add no database query.
- **POL-09:** `GET /api/workspaces/:ws/policy`.
- **Dashboard:**
  - `/orgs/:org/policies` (TAD-03): org admins edit; auditors read. It lists freezes in force with the override, and the workspaces that go further than the organization.
  - Workspace settings list what the organization imposes.
  - Key pages show policy violations.
- `requireMfa` moved to SES-03 (9.7), to ship with MFA itself.

#### Testing

`orgPolicy.test.ts` covers:

- pattern matching, approval resolution, key, freeze and IP checks (unit);
- policy read and write, permissions and field audit;
- approval defaults applied and weaker workspace policies refused, including the GitOps plan;
- key policy on create and rotate, for workspace and org keys, and flagged keys;
- the retention floor;
- org freezes on matching environments only, with an audited override;
- locked SSO;
- idle and maximum session at refresh;
- the IP allowlist for users, keys, org routes and manifests, behind a proxy, and the self-lockout guard.

Registry: 61 files, 420 tests. The policies page and the workspace settings were fetched as org admin, auditor and member against a local registry.

### 2026-10-11 — Phase 9.4: tenant admin dashboard

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** TAD-01, TAD-04, TAD-05, TAD-06, TAD-07, TAD-08, AUD-07, AUD-08

#### What changed

- **AUD-07:** workspace, org and instance audit APIs add `actor: { type, id, label, deleted }` (`services/auditActors.ts`). Users show their email and keys their name and prefix. An organization's keys acting in a workspace are resolved in the org scope. An erased user is `deleted user #<first 8 hex of sha256(id)>`.
- **AUD-08:** `actor` accepts an email (any case) as well as an id. The instance log gains `actor`, `action`, `resourceId`, `from` and `to`. Malformed dates are `400`.
- **TAD-05:** `OrgApiKey.gracePeriodEnd` (migration `20261011180000_org_key_rotation`). `POST /api/orgs/:org/keys/:id/rotate` issues a key with the same name, scopes, workspaces, modules and expiry, and the old one works for `gracePeriodHours` (default 24). The list adds `status`, `gracePeriodEnd`, `createdBy` with email, and `unused` (active and idle for 90 days).
- **TAD-06:** the org home is searchable and paginated. Each workspace has `suspended`, `frozenEnvironments` and `pendingApprovals`; the organization has `suspended` and its 10 latest pending approvals.
- **TAD-07:** catalog search and filters (workspace, environment, shared), pagination, and `GET /api/orgs/:org/modules/:id/consumers`.
- **Dashboard:**
  - Org settings page (TAD-01).
  - Keys page with rotation, expiry, module scope, creator and unused warning.
  - Org home search, badges and approvals panel.
  - Catalog filters, consumers and request access (PPL-07).
  - Audit filters, readable actors and event details on all three audit pages.
  - Shared header with breadcrumbs, switcher and user menu (TAD-08). The user menu's sessions entry comes with SES-02 (9.7).
  - Org pages a role can't use are 404.

#### Testing

`orgDashboard.test.ts` covers:

- actor labels for users, workspace keys, org keys, erased users and system actors, in workspace and org logs;
- email and date filters, and the instance log;
- org key rotation: the old key works during the grace period and gets `401` after it;
- a second rotation is refused with `409`;
- the unused flag;
- the org home: pagination, search, suspended, frozen and pending approvals;
- catalog search, filters, pagination and consumers.

Registry: 60 files, 409 tests. Dashboard: typecheck, lint, unit tests and `next build`. Every org page was fetched for each org role against a local registry.

### 2026-10-11 — Phase 9.3: invitations, people, access requests, org roles

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** PPL-01, PPL-02, PPL-03, PPL-06, PPL-07, PPL-08

#### What changed

- **PPL-01/02:**
  - New `Invitation` table (migration `20261011170000_invitations_access_requests`). Pending workspace memberships become invitations: a data migration converts existing ones.
  - Workspace and org invitations: create, list, resend (new link) and revoke. They are emailed with an accept link when email is configured, and the link is always returned to the inviter.
  - `GET /api/invitations/:token` and `POST /api/invitations/:token/accept` require the invited, verified email and a session that can reach the tenant. Signing in still accepts matching invitations, within the session's reach.
  - Owners invited at org workspace creation (TLC-05) are invitations too, and are emailed.
- **PPL-03:** `GET /api/orgs/:org/people`.
- **PPL-06:** workspace members include org admins who administer the workspace without a membership. Invitations are listed separately.
- **PPL-07:** `AccessRequest` lets org members ask to join a workspace, and its admins approve or deny. The org home reports `yourRole` and `accessRequested`.
- **PPL-08:** org roles `org_auditor` (reads the audit log, exports, People, and the SSO, provisioning and SCIM settings) and `org_billing`.
- **Dashboard:**
  - `/invite/:token` page (public).
  - Workspace members page: invitations, access requests, and implicit admins.
  - Org People page.
  - Request access on the org home.
  - New roles in the role pickers, and Audit and People in the nav for auditors.

#### Testing

`people.test.ts` covers the invitation lifecycle and email, link acceptance by the right account only, resend, expiry and revoke, owner-invite limits, org invitations with the auditor role, People, implicit admins and access requests. The auth, scope and ownerless tests now use invitations. The data migration SQL was run on seeded rows in a rolled-back transaction. The dashboard pages were fetched as signed-in users against a local registry and dashboard. Registry 59 files / 402 tests.

### 2026-10-11 — Ownership transfers and tenant exports

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** TLC-06, TLC-07

#### What changed

- **TLC-06:** `OwnershipTransfer` (migration `20261011160000_ownership_transfers`, RLS like SCIM rows). Workspace owners and org admins propose a handover to a member, who accepts within 7 days; the sender steps down to admin or `org_member`. The recipient can decline and the sender can withdraw. `GET /api/transfers` lists pending ones.
- **TLC-07:** `GET /api/workspaces/:ws/export` and `GET /api/orgs/:org/export` stream JSON Lines. There is no export job or stored file, so nothing sensitive lingers in a bucket. Batches run in their own tenant transactions. Each export is audited.
- **Dashboard:**
  - Workspace settings: transfer form and export download.
  - Org members page: admin-seat transfer.
  - Org audit page: full export link.
  - Home page: incoming transfers with accept and decline.
  - New download route `/api/tenant-export`, which forwards the session.

#### Why

Requirement change: TLC-07 originally asked for a background job and a 24-hour link. Streaming gives the same data with less to secure.

#### Testing

`transfersExports.test.ts`: workspace and org transfers, recipient-only accept, expiry, replacement, decline, audit, export contents and permissions, no key secrets, deleted workspaces left out. Registry 58 files / 393 tests.

### 2026-10-11 — Phase 9.2: soft delete, restore, purge, org suspension, creation policy

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** TLC-01, TLC-02, TLC-03, TLC-04, TLC-08, AUD-05, ADR-011

#### What changed

- **TLC-01/02:**
  - Workspace owners delete their workspace with `DELETE /api/workspaces/:ws?confirm=`. Every delete path (owner, org admin or org key, instance admin) is now a soft delete (`services/tenantLifecycle.ts`).
  - A deleted workspace answers `410 WORKSPACE_DELETED`, and its manifests `410 Gone`, with no last-known-good fallback. Its published copies leave the CDN and its shared modules leave the organization's manifests. It drops out of `/api/me` and the org views (`withOrg` skips deleted workspaces).
  - Owners and org admins restore it (`POST /api/workspaces/:ws/restore`), and so do instance admins.
  - Deleted organizations get a `purgeAfter` and can be restored by instance admins.
- **TLC-03:** the hourly `tenant.purge` job purges workspaces past `purgeAfter` (objects, then rows), then organizations with no workspaces left, which frees their slug. `HARMONIQ_TENANT_RESTORE_DAYS` (default 30; `0` purges at once).
- **TLC-04:** instance admins suspend and unsuspend an organization. Its workspaces and org keys refuse changes (`403 ORGANIZATION_SUSPENDED`), and so do its non-GET org routes.
- **TLC-08:** instance setting `tenancy` (`anyone`, `verified_domains` with `allowedDomains`, `instance_admins`) for creating organizations and standalone workspaces.
- **AUD-05:** `OrganizationAuditEvent` and `ScimAuditEvent` lose their organization FK (migration `20261011150000_tenant_lifecycle`).
- **Dashboard:**
  - Workspace settings: a danger zone for owners.
  - Home page: "Recently deleted" with restore.
  - Org home: deleted badges, and delete and restore actions.
  - Admin panel: deletion status and restore for workspaces; suspend, unsuspend and restore for organizations; the creation policy on the sign-in page.
- `@harmoniq/client`: a test confirms a `410` manifest falls back like `404`, with backoff.

#### Testing

`tenantLifecycle.test.ts` (owner-only delete, 410s for users, keys and cached manifests, `/api/me`, restore, published copies, purge and immediate purge, admin delete and restore, org delete, restore and purge with slug reuse, org suspension), `tenancyPolicy.test.ts` (every mode, org admins unaffected, validation). Existing deletion tests now expect a soft delete. Registry 57 files / 388 tests.

### 2026-10-11 — Terraform workspace owners, separate metrics port

**Type:** feature  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** TLC-05, INST-25

#### What changed

- Terraform: `harmoniq_workspace.owners` (set of emails) invites the workspace's owners at creation. It isn't read back, because org keys don't manage members. Provider docs and examples are regenerated.
- `HARMONIQ_METRICS_PORT` serves `/metrics` on its own listener (with the token, if set), and the API port stops serving it. Helm `registry.metricsPort` (chart 0.3.0) adds the container and Service port.

#### Testing

Terraform acceptance suite (`TF_ACC=1`, Terraform 1.16.5) against a local registry, including `owners`. `metricsAccess.test.ts` covers the separate port, token and 404s. `helm lint` and `helm template` were run with and without `metricsPort`.

### 2026-10-11 — Organization-scoped RLS, audit retention, deletion purge, invitation scope

**Type:** security, bugfix  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** MT-07, MT-08, MT-09, MT-10, AUD-05, TLC-03, PPL-02, ADR-010, ADR-011

#### What changed

- **MT-07/08 (ADR-010):** migration `20261011130000_org_rls` puts the organization tables under RLS and lets workspace-scoped tables admit the current organization's workspaces. `withOrg` in `@harmoniq/db` resolves those workspaces inside the transaction.
  - Moved to `withOrg`: organization routes (home, members, workspaces, audit and export, catalog, keys), org SSO and provisioning routes, org SCIM, org SSO provisioning, and org-shared modules.
  - Attaching a workspace runs in that workspace's own scope.
- **MT-09:** an ESLint rule rejects `systemDb` in registry routes unless the use is marked with its reason. Files that span tenants (instance admin, sign-in, SAML, SCIM) say why at the top. `gitops` now uses `withTenant`.
- **MT-10:** `tenantIsolation.test.ts` calls every GET route of the OpenAPI document as one organization's admin and org key, and fails on any trace of another organization or any 5xx.
- **AUD-05 (P0-2):**
  - `AuditEvent` and `ScimAuditEvent` lose their cascading foreign key to `Workspace`, so a deleted workspace's trail stays.
  - `gc.auditRetention` removes those events once they are older than `HARMONIQ_AUDIT_RETENTION_DAYS` (default 400).
  - `GET /api/admin/workspace-audit/:workspaceId/export` gives instance admins the log of a deleted workspace.
- **TLC-03 (P0-3):** deleting a workspace also deletes its bundles and published manifest and import-map copies, in its bucket and in the instance storage. The counts are in the deletion's audit event.
- **PPL-02 (P1-9):** a sign-in through a workspace's own SSO accepts only that workspace's invitations, and one through an organization's SSO only those of the org's workspaces that use it. Instance-wide methods still accept all.
- Member counts on the org home and the instance admin workspace list count joined members only, not pending invitations.

#### Why

These close the remaining integrity findings of the [gap analysis](../multi-tenancy-gap-analysis.md): P0-2, P0-3 (partly), P0-7 and P1-9.

#### Testing

`rls.test.ts` (organization scope), `tenantIsolation.test.ts`, `workspaceDeletion.test.ts` (purge on both storages, failing storage, audit kept and exported, retention), `invitationScope.test.ts`. Full suites: registry 55 files / 373 tests, db 15 tests, web 21 tests; lint clean.

### 2026-10-11 — Phase 9.1: owners, offboarding, verified domains, database role check

**Type:** feature, security  
**PR / Branch:** `feat/tenant-admin-phase-9`  
**Refs:** TLC-05, PPL-04, PPL-05, DOM-01–DOM-05, MT-11

#### What changed

- **TLC-05:** `requireWorkspace` gives org admins `owner` while a workspace has no joined owner (`admin` otherwise). Org admins may assign and change owners (`assertCanAssign`, `request.viaOrgAdmin`). The forced-SSO exemption still applies only to real owners. `POST /api/orgs/:org/workspaces` accepts `owners: [email]`, which become owner invitations. `GET /api/workspaces/:ws` reports `viaOrgAdmin`.
- **PPL-04:** removing an org member removes them from every workspace of the organization (each workspace's last owner is kept), revokes the workspace keys and org keys they created (`?keepKeys=true` keeps them), and ends their org-SSO sessions. The response is now `200` with the effects (was `204`). This shares `removeFromWorkspaces` with SCIM deprovisioning.
- **PPL-05:** removing a workspace member revokes the API keys they created there unless `?keepKeys=true`.
- **DOM-01..05:**
  - New `VerifiedDomain` table (migration `20261011120000_verified_domains`, RLS on `workspaceId`) and `services/domains.ts`.
  - Endpoints under `/api/orgs/:org/domains` and `/api/workspaces/:ws/domains`, plus `/api/admin/domains` to release a claim.
  - SSO discovery uses verified domains. During the grace period it also routes an unverified domain that exactly one tenant lists, never an ambiguous one.
  - OIDC and SAML configurations load only the trusted domains the tenant may use, so another tenant's domain no longer makes an IdP's emails count as verified.
  - Daily `domains.recheck` job.
  - Dashboard: Verified domains on both SSO pages.
- **MT-11:** a production registry refuses to start while `DATABASE_URL`'s role accepts the placeholder password. The applied migration is left alone.
- Dashboard: org removal reports what was removed, "keep their API keys" options, and org admins can pick `owner`.

#### Why

These are the [gap analysis](../multi-tenancy-gap-analysis.md) P0 items P0-1 and P0-4 to P0-6. Domain verification also closes a related path the analysis hadn't covered: a trusted domain made an IdP's emails count as verified even without `email_verified`.

#### Testing

`ownerlessWorkspace.test.ts`, `offboarding.test.ts`, `domains.test.ts` (claim, verify, uniqueness, discovery during and after grace, trusted-domain filtering, re-check, instance release), `dbRoleCheck.test.ts`. Full registry suite green (53 files).

### 2026-10-11 — Gap analysis, requirements and implementation plan

**Type:** docs  
**PR / Branch:** —  
**Refs:** MT-07–MT-12, TLC-01–TLC-08, PPL-01–PPL-08, POL-01–POL-09, DOM-01–DOM-05, PLN-04–PLN-06, USG-01–USG-04, SES-01–SES-04, AUD-05–AUD-09, INST-19–INST-22, TAD-01–TAD-10, ORG-08, INST-09

#### What changed

- [Multi-tenancy gap analysis](../multi-tenancy-gap-analysis.md) of the tenant model, isolation, the org dashboard and the instance admin.
- New requirements in [`requirements.md §19`](../requirements.md).
- Phase 9 task checklists in [`implementation-plan.md`](../implementation-plan.md).
- Proposed ADR-010 (org-scoped RLS), ADR-011 (tenant soft delete and audit retention) and ADR-012 (usage metering) in [`architecture.md`](../architecture.md).
- Corrected statuses in related docs: `ORG-08` (approval defaults) and `PLN-03` are partial; `INST-09` lacks storage bytes; `BYOB-13` doesn't remove bucket objects.

#### Why

Enterprise adoption needs a complete tenant lifecycle and self-service tenant administration. The review found integrity defects (ownerless workspaces, audit loss and leftover objects on deletion, unverified SSO domains, incomplete offboarding) alongside missing admin features.

#### Testing

Docs only. Every finding was checked against the code on `main` (`604a1a3`), with file and line references in the gap analysis.
